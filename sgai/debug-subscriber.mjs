#!/usr/bin/env node
// Isolated test harness for the SGAI Event Timeline prototype -- lets you
// verify the whole server-side pipeline from the terminal, without a
// browser or player. Subscribes to the events broadcast published by
// ad-decisioning-publisher.mjs and prints each record, plus the subscriber
// action it *would* take per the SGAI-over-MOQ spec's Subscriber Behavior
// section. No MSE/player code is touched -- console output only.
//
// Usage:
//   node debug-subscriber.mjs --url "https://localhost:4443#token=XYZ789" \
//     --events-broadcast bbb-events [--content-broadcast bbb.hang] [--ad-broadcast bbb-ad.hang] \
//     [--fire-beacons true]
//
// It also reads the "creatives" track (draft-riedl-moq-ad-creative-signaling-00)
// and logs each pod record. With --fire-beacons true it also requests the tracking
// URLs at the times a player would (impression at the break start, then the
// quartiles by the clock), so CI can check the dashboard's beacon sink headless.
//
// A URI fragment on --url (e.g. "#token=XYZ789") is parsed exactly like a real
// player would parse its own connection URL's fragment, and resolved against
// any %token% placeholder found in a received record (draft-ietf-moq-msf's
// Variable Substitution section; see lib/msf-uri.mjs). The fragment is
// client-side only, so it rides along on --url without affecting the
// connection itself.
//
// On a relay started with stream.sh --auth/--auth-key, put the viewer token
// stream.sh prints in --url's query: "http://localhost:4443/?jwt=<token>#token=XYZ789".
import * as Msf from "@moq/msf";
import { CATALOG_TRACK_NAME, connectRelay, Moq, waitForBroadcast } from "./transport.mjs";
import { SEGMENTATION_TYPE, SEGMENTATION_TYPE_NAMES } from "./event-timeline.mjs";
import { parseFragmentVars, parseUri, substitute } from "../lib/msf-uri.mjs";
import { parseArgs } from "../lib/cli.mjs";
import { dueEvents, podSchedule, readCreativeRecord, scheduleKey, validateCreativeRecord, withClientId } from "../lib/ad-tracking.mjs";
import { createLogger } from "../lib/log.mjs";

const log = createLogger("sgai-subscriber");

const args = parseArgs(process.argv.slice(2));
const url = args.url;
const eventsBroadcast = args["events-broadcast"];
const contentBroadcast = args["content-broadcast"] ?? "<content-broadcast>";
const adBroadcast = args["ad-broadcast"] ?? "<ad-broadcast>";
const templateVars = url ? parseFragmentVars(url) : {};
const fireBeacons = args["fire-beacons"] === "true";
// Pseudonymous, per-run client id (draft section 7.1). Never a device id.
const clientId = `debug-${Math.random().toString(36).slice(2, 10)}`;

// Creative records by their m, so the SCTE-35 record of the same break finds its
// creative (draft section 5.2: both carry the same index).
const creatives = new Map();
let tracking = null;

function fire(entry) {
    tracking.fired.add(scheduleKey(entry));
    for (const raw of entry.urls) {
        const target = withClientId(raw, clientId);
        fetch(target)
            .then((res) => log(`  BEACON ${entry.event} creative=${entry.creative} -> ${res.status}`))
            .catch((err) => log(`  BEACON ${entry.event} creative=${entry.creative} failed: ${err.message}`));
    }
}

function startTracking(m) {
    const creative = creatives.get(m);
    if (!creative) {
        log(`  no creative record for m=${m}, no tracking`);
        return;
    }
    const schedule = creative.pods.flatMap(podSchedule);
    tracking = { schedule, fired: new Set(), startedAt: Date.now(), startM: m };
    tracking.timer = setInterval(() => {
        for (const entry of dueEvents(schedule, Date.now() - tracking.startedAt, tracking.fired)) fire(entry);
    }, 100);
}

// Nothing plays here, so the break's own length on the timeline (end m minus start m)
// counts as played: a break that ran to its end fires "complete" and "podEnd", even
// when its records arrived late or all at once.
function stopTracking(m) {
    if (!tracking) return;
    clearInterval(tracking.timer);
    const elapsed = Math.max(Date.now() - tracking.startedAt, m - tracking.startM);
    for (const entry of dueEvents(tracking.schedule, elapsed, tracking.fired)) fire(entry);
    tracking = null;
}

if (!url || !eventsBroadcast) {
    console.error(
        "Usage: debug-subscriber.mjs --url <relayUrl> --events-broadcast <name> " +
            "[--content-broadcast <name>] [--ad-broadcast <name>]",
    );
    process.exit(1);
}

let stopping = false;
process.on("SIGINT", () => {
    stopping = true;
});

while (!stopping) {
    let conn;
    const origin = new Moq.Origin.Producer();
    try {
        conn = await connectRelay(url, { consume: origin });
        log(`connected to ${url}, waiting for '${eventsBroadcast}' to be announced...`);

        const broadcast = await waitForBroadcast(origin, eventsBroadcast);
        if (!broadcast) throw new Error("announced stream ended before broadcast appeared");

        log(`'${eventsBroadcast}' is live, subscribing to the events track...`);

        // Sanity-check the catalog through the real MSF schema (Msf.decode() runs
        // inside Msf.fetch()) instead of trusting the publisher's raw JSON on faith.
        const catalogTrack = broadcast.track(CATALOG_TRACK_NAME).subscribe({ priority: 0 }).ordered();
        const catalog = await Msf.fetch(catalogTrack);
        if (catalog) {
            log(`catalog: ${catalog.tracks.map((t) => `${t.name} (${t.packaging})`).join(", ")}`);
        } else {
            log("catalog track closed before a snapshot arrived");
        }

        const eventsTrack = broadcast.track("events").subscribe({ priority: 0 });

        // Media Timeline: logged on its own, concurrently with the Event Timeline
        // loop below -- a real subscriber consumes both per the spec's
        // Configuration principle (subscribe to both the media timeline and the
        // event timeline), not just the ad-decisioning signaling.
        (async () => {
            const mediaTimeTrack = broadcast.track("mediatime").subscribe({ priority: 0 }).ordered();
            for (;;) {
                const entry = await mediaTimeTrack.readJson();
                if (entry === undefined) break;
                const [mediaMs, location, wallMs] = entry;
                log(`MEDIATIME m=${mediaMs}ms location=[${location.join(",")}] wall=${new Date(wallMs).toISOString()}`);
            }
        })().catch((err) => log(`mediatime track error: ${err.message ?? err}`));

        // Ad creative signaling: one group per break, one pod record in it.
        (async () => {
            const creativesTrack = broadcast.track("creatives").subscribe({ priority: 0 });
            for (;;) {
                const group = await creativesTrack.recvGroup();
                if (!group) break;
                for (;;) {
                    // The next break's group can arrive before this one is closed: @moq/net
                    // then drops this group (TooFarBehind). Its record was already read.
                    const record = await group.readJson().catch((err) => {
                        if (err?.name !== "TooFarBehind") throw err;
                        return undefined;
                    });
                    if (record === undefined) break;
                    const invalid = validateCreativeRecord(record);
                    if (invalid) {
                        log(`INVALID creative record (${invalid})`);
                        continue;
                    }
                    const creative = readCreativeRecord(record);
                    for (const pod of creative.pods) {
                        log(`RECV creative pod ${pod.id} (m=${record.m}ms)`);
                        for (const slot of pod.slots) {
                            const events = [...slot.tracking, ...pod.tracking].map((t) => t.event).join(",");
                            log(`  creative ${slot.id} duration=${slot.durationMs / 1000}s tracking=${events}`);
                        }
                    }
                    if (record.m !== undefined) creatives.set(record.m, creative);
                    // Only the last few breaks matter.
                    for (const key of [...creatives.keys()].slice(0, -4)) creatives.delete(key);
                }
            }
        })().catch((err) => log(`creatives track error: ${err.message ?? err}`));

        // The publisher writes one group per ad-break cycle, one frame per event. Read each
        // group to its end, so no event of a cycle is skipped when the next cycle's group
        // arrives.
        let group;
        while (!stopping) {
            const record = group ? await group.readJson() : undefined;
            if (record === undefined) {
                group = await eventsTrack.recvGroup();
                if (group) continue;
                log("track closed by publisher, exiting");
                stopping = true;
                break;
            }

            const { m, data } = record;
            const typeName = SEGMENTATION_TYPE_NAMES[data.segmentation_type_id] ?? data.segmentation_type_id;
            log(`RECV ${typeName} (event_id=${data.segmentation_event_id}, m=${m}ms)`);

            switch (data.segmentation_type_id) {
                case SEGMENTATION_TYPE.PROVIDER_PLACEMENT_OPPORTUNITY_START:
                    log(`  [would] UNSUBSCRIBE content ('${contentBroadcast}')`);
                    if (fireBeacons) startTracking(m);
                    break;
                case SEGMENTATION_TYPE.PROVIDER_ADVERTISEMENT_START: {
                    const rawUpid = data.segmentation_upid_uri ?? adBroadcast;
                    const upid = substitute(rawUpid, templateVars);
                    if (upid !== rawUpid) log(`  resolved upid template '${rawUpid}' -> '${upid}' using --url's fragment`);
                    try {
                        const { namespace, track } = parseUri(upid);
                        log(`  [would] FETCH ad ('${upid}') -- ns=${namespace ?? "<none>"} t=${track ?? "<none>"}`);
                    } catch {
                        log(`  [would] FETCH ad ('${upid}')`); // not a parseable moqt:// URL (e.g. a bare URN)
                    }
                    break;
                }
                case SEGMENTATION_TYPE.PROVIDER_PLACEMENT_OPPORTUNITY_END:
                    log(`  [would] RESUBSCRIBE content ('${contentBroadcast}')`);
                    if (fireBeacons) stopTracking(m);
                    break;
                case SEGMENTATION_TYPE.PROGRAM_BLACKOUT_OVERRIDE:
                    if (data.no_regional_blackout_flag === false) {
                        log(`  [would] ENFORCE blackout -- switch to alternate content ('${data.segmentation_upid_uri}')`);
                    } else {
                        log("  [would] RESTORE normal delivery");
                    }
                    break;
                default:
                    break;
            }
        }
    } catch (err) {
        log(`connection error: ${err.message ?? err}`);
        if (!stopping) {
            log("retrying in 2s (events broadcast may not be announced yet)...");
            await new Promise((resolve) => setTimeout(resolve, 2000));
        }
    } finally {
        conn?.close();
        origin.close();
    }
}
