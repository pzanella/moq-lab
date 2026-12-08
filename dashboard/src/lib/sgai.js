// The browser side of SGAI: reads the Event Timeline that
// sgai/ad-decisioning-publisher.mjs publishes and hands each record to the player.
// It does what sgai/debug-subscriber.mjs only logs ("[would] FETCH ad", ...).
import * as Moq from "@moq/net";
// Shared with the publisher and the debug subscriber. The Containerfile copies this
// one file next to the dashboard, so the path also works in the image build.
import { dueEvents, podSchedule, readCreativeRecord, scheduleKey, withClientId } from "../../../lib/ad-tracking.mjs";

const RECONNECT_MS = 2000;

// segmentation_type_id values, as sgai/event-timeline.mjs writes them.
export const SEGMENTATION_TYPE = {
    PLACEMENT_OPPORTUNITY_START: "0x34",
    PLACEMENT_OPPORTUNITY_END: "0x35",
    AD_START: "0x30",
    AD_END: "0x31",
    PROGRAM_BLACKOUT_OVERRIDE: "0x18",
};

export const SEGMENTATION_TYPE_NAMES = {
    "0x34": "Placement Opportunity Start",
    "0x35": "Placement Opportunity End",
    "0x30": "Ad Start",
    "0x31": "Ad End",
    "0x18": "Program Blackout Override",
};

// The broadcast an upid points at: `ns=` of a moqt:// URL (lib/msf-uri.mjs's
// buildUri()), e.g. moqt://localhost?ns=bbb-ad-0.hang. Undefined for anything else.
export function upidBroadcast(upid) {
    if (!upid) return undefined;
    try {
        return new URL(upid).searchParams.get("ns") ?? undefined;
    } catch {
        return undefined;
    }
}

export class EventTimeline {
    #relayUrl;
    #broadcast;
    #onRecord;
    #onCreative;
    #onState;
    #abort = new AbortController();

    constructor({ relayUrl, broadcast, onRecord, onCreative, onState }) {
        this.#relayUrl = relayUrl;
        this.#broadcast = broadcast;
        this.#onRecord = onRecord;
        this.#onCreative = onCreative;
        this.#onState = onState;
        this.#run();
    }

    close() {
        this.#abort.abort();
    }

    async #run() {
        const signal = this.#abort.signal;
        while (!signal.aborted) {
            const origin = new Moq.Origin.Producer();
            let conn;
            try {
                this.#onState("connecting");
                conn = await Moq.Connection.connect({ url: new URL(this.#relayUrl), consume: origin, signal });
                await this.#read(origin, conn, signal);
            } catch (err) {
                if (!signal.aborted) console.warn("[dashboard] event timeline:", err);
            } finally {
                conn?.close();
                origin.close();
            }
            if (signal.aborted) return;
            this.#onState("reconnecting");
            await new Promise((resolve) => setTimeout(resolve, RECONNECT_MS));
        }
    }

    async #read(origin, conn, signal) {
        const request = origin.request(Moq.Path.from(this.#broadcast), { announced: true });
        const stop = Promise.race([conn.closed, new Promise((resolve) => signal.addEventListener("abort", resolve))]).then(
            () => null,
        );
        try {
            let broadcast = request.active.peek();
            while (!broadcast) {
                this.#onState("waiting");
                if ((await Promise.race([request.active.changed(), stop])) === null) return;
                broadcast = request.active.peek();
            }
            this.#onState("live");

            // "events" carries the SCTE-35 records, "creatives" the ad creative records
            // (draft-riedl-moq-ad-creative-signaling-00), both read at the same time.
            await Promise.all([
                this.#readTrack(broadcast, "events", stop, this.#onRecord),
                // A publisher without the creatives track must not break the events
                // track: a failure here is only logged.
                this.#onCreative
                    ? this.#readTrack(broadcast, "creatives", stop, this.#onCreative).catch((err) =>
                          console.warn("[dashboard] creatives track:", err),
                      )
                    : null,
            ]);
        } finally {
            request.close();
        }
    }

    // One group per ad-break cycle, one record per frame. Read each group to its
    // end, so no record of a cycle is skipped when the next group arrives. A new
    // subscription starts at the current cycle's group, so a page opened in the
    // middle of a break still gets its Ad Start (and its creative record).
    async #readTrack(broadcast, name, stop, onRecord) {
        const track = broadcast.track(name).subscribe({ priority: 0 });
        try {
            for (;;) {
                const group = await Promise.race([track.recvGroup(), stop]);
                if (!group) return;
                try {
                    for (;;) {
                        const record = await Promise.race([group.readJson(), stop]);
                        if (!record) break;
                        onRecord(record);
                    }
                } catch (err) {
                    // The next cycle's group can arrive before this one is closed. @moq/net
                    // then drops this group, and a read still waiting on it fails with
                    // TooFarBehind. Its records were already read, so go on with the
                    // next group instead of dropping the whole track.
                    if (err?.name !== "TooFarBehind") throw err;
                }
            }
        } finally {
            track.close();
        }
    }
}

// How often the tracker checks for due events. A quartile fires at most this late.
const TICK_MS = 200;
// At the end of a break, events due this much later still fire: the break ends on
// the publisher's clock, which is a little ahead of the first ad frame drawn here.
const END_TOLERANCE_MS = 1500;

// Fires the tracking URLs of one ad break, at the times draft-riedl (SVTA 2053-1)
// gives them: impression and podStart at the first ad frame, the quartiles by the
// time played since then, complete and podEnd at the end. `onBeacon` gets each
// request as it goes out, for the "Ad tracking" list.
export class AdTracker {
    #schedule;
    #fired = new Set();
    #startedAt = null;
    #timer = null;
    #clientId;
    #onBeacon;

    constructor(creative, { clientId, onBeacon }) {
        this.#schedule = creative.pods.flatMap(podSchedule);
        this.#clientId = clientId;
        this.#onBeacon = onBeacon;
    }

    // Called on the first ad frame drawn: the VAST/SVTA "impression" moment.
    start() {
        if (this.#startedAt !== null) return;
        this.#startedAt = performance.now();
        this.#tick(0);
        this.#timer = setInterval(() => this.#tick(0), TICK_MS);
    }

    // Called when the break ends (Placement Opportunity End). If the ad never drew a
    // frame, nothing fires: it was never seen.
    stop() {
        clearInterval(this.#timer);
        if (this.#startedAt !== null) this.#tick(END_TOLERANCE_MS);
        this.#startedAt = null;
    }

    #tick(toleranceMs) {
        const elapsed = performance.now() - this.#startedAt;
        for (const entry of dueEvents(this.#schedule, elapsed, this.#fired, toleranceMs)) {
            this.#fired.add(scheduleKey(entry));
            for (const url of entry.urls) this.#send(entry, withClientId(url, this.#clientId), elapsed);
        }
    }

    // no-cors: the beacon is a fire-and-forget GET, like a tracking pixel. The answer
    // can't be read then, so "sent" only means the request left without a network
    // error.
    #send(entry, url, elapsedMs) {
        const beacon = { id: `${scheduleKey(entry)}|${url}`, event: entry.event, creative: entry.creative, at: Date.now(), elapsedMs, url, status: "pending" };
        this.#onBeacon(beacon);
        fetch(url, { mode: "no-cors", keepalive: true, cache: "no-store" })
            .then(() => this.#onBeacon({ ...beacon, status: "sent" }))
            .catch(() => this.#onBeacon({ ...beacon, status: "failed" }));
    }
}

export { readCreativeRecord };
