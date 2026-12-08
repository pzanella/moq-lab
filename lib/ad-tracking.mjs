// Ad creative signaling helpers, per draft-riedl-moq-ad-creative-signaling-00
// (SVTA 2053-1 carried on an MSF Event Timeline track). Pure functions, no I/O:
// the publisher (sgai/), the debug subscriber, the SSAI tracker and the dashboard
// player all use them, so they agree on what a record looks like and on when each
// tracking event is due.
//
// The dashboard is built from its own folder (see Containerfile), which copies
// only this file next to it. Keep it free of imports for that reason.

// The eventType of the creative track (draft section 3). Unversioned: the version
// lives inside the payload (the envelope's "version": 2).
export const AD_CREATIVE_EVENT_TYPE = "urn:svta:advertising-wg:ad-creative-signaling";

// Envelope types the draft allows (section 4.3).
export const ENVELOPE_TYPES = ["pod", "slot", "trackingEvent"];

// Where each time-driven tracking event sits in a creative, as a fraction of its
// duration. The draft leaves this to "event-type semantics" (SVTA 2053-1 section
// 4.4.5, which follows VAST) when an event has no explicit offset. Events that
// depend on the viewer (pause, mute, click, ...) are not here: no timer fires them.
export const QUARTILES = [
    { event: "start", fraction: 0 },
    { event: "firstQuartile", fraction: 0.25 },
    { event: "midpoint", fraction: 0.5 },
    { event: "thirdQuartile", fraction: 0.75 },
    { event: "complete", fraction: 1 },
];

const EVENT_FRACTION = {
    impression: 0,
    creativeView: 0,
    podStart: 0,
    ...Object.fromEntries(QUARTILES.map(({ event, fraction }) => [event, fraction])),
    podEnd: 1,
};

const INDEX_FIELDS = ["t", "l", "m"];

// Checks the two rules of draft section 4.1 (the same rules as the draft's JSON
// Schema): exactly one index field, and a data member with one Version 2 envelope.
// Returns null when the record is valid, or the reason it is not. The reason names
// match the draft's invalid test vectors.
export function validateCreativeRecord(record) {
    if (!record || typeof record !== "object" || Array.isArray(record)) return "not-an-object";
    const indexes = INDEX_FIELDS.filter((f) => record[f] !== undefined);
    if (indexes.length > 1) return "two-index-fields";
    if (indexes.length === 0) return "no-index-field";
    const { data } = record;
    if (data === undefined) return "missing-data";
    if (!data || typeof data !== "object" || Array.isArray(data)) return "missing-data";
    // A Version 1 payload is a bare pod/slot object, with no envelope around it.
    if (data.version === undefined) return "v1-bare-payload";
    if (data.version !== 2) return "wrong-envelope-version";
    if (!ENVELOPE_TYPES.includes(data.type)) return "unknown-envelope-type";
    if (!Array.isArray(data.payload)) return "payload-not-an-array";
    return null;
}

// Only http(s) tracking URLs are used. The draft asks for https only (section 11);
// this sandbox serves its beacon sink over plain http on localhost, so http is
// allowed too.
function isWebUrl(url) {
    try {
        const { protocol } = new URL(url);
        return protocol === "https:" || protocol === "http:";
    } catch {
        return false;
    }
}

// The draft shows tracking entries in two shapes. The worked example (section 6)
// uses `tracking: [{ type, urls, offset? }]` with times in seconds. The appendix
// uses `trackingEvents: [{ event, startTime, urls }]` with times in milliseconds.
// Both are read here, and every time comes out in milliseconds.
function readTracking(container, msPerUnit) {
    const out = [];
    for (const item of container.tracking ?? []) {
        const offsetMs = typeof item.offset === "number" ? item.offset * 1000 : null;
        out.push({ event: item.type, offsetMs, urls: item.urls });
    }
    for (const item of container.trackingEvents ?? []) {
        const offsetMs = typeof item.startTime === "number" ? item.startTime * msPerUnit : null;
        out.push({ event: item.event, offsetMs, urls: item.urls });
    }
    return out
        .map((t) => ({ ...t, urls: Array.isArray(t.urls) ? t.urls.filter(isWebUrl) : [] }))
        .filter((t) => typeof t.event === "string" && t.urls.length > 0);
}

// Appendix-shaped containers (`trackingEvents`, `startTime`) count in milliseconds,
// worked-example-shaped ones (`tracking`, `start`) in seconds.
function unitOf(container) {
    return container.trackingEvents !== undefined || container.startTime !== undefined ? 1 : 1000;
}

function readSlot(slot, podStartMs) {
    const unit = unitOf(slot);
    const durationMs = (Number(slot.duration) || 0) * unit;
    // A slot's start is relative to its pod (draft section 5.4). In the appendix
    // shape, startTime repeats the pod's own startTime, so it is made relative here.
    let startMs = 0;
    if (typeof slot.start === "number") startMs = slot.start * 1000;
    else if (typeof slot.startTime === "number" && podStartMs !== null) startMs = slot.startTime - podStartMs;
    return {
        id: slot.id ?? slot.identifiers?.[0]?.value ?? null,
        identifiers: Array.isArray(slot.identifiers) ? slot.identifiers : [],
        startMs: Math.max(0, startMs),
        durationMs,
        tracking: readTracking(slot, unit),
        remote: slot.$remote ?? null,
    };
}

// Turns a valid record into the pods it describes, with every time in milliseconds
// and relative to the pod. Returns null for an invalid record. Only "pod" envelopes
// are read: the draft recommends one pod per placement opportunity, and that is
// what sgai/ad-decisioning-publisher.mjs writes.
export function readCreativeRecord(record) {
    if (validateCreativeRecord(record) !== null) return null;
    const { data } = record;
    if (data.type !== "pod") return { index: indexOf(record), features: data.features ?? {}, pods: [] };
    const pods = data.payload
        .filter((p) => p && typeof p === "object")
        .map((pod) => {
            const unit = unitOf(pod);
            const podStartMs = typeof pod.startTime === "number" ? pod.startTime : null;
            return {
                id: pod.id ?? null,
                durationMs: (Number(pod.duration) || 0) * unit,
                tracking: readTracking(pod, unit),
                slots: (Array.isArray(pod.slots) ? pod.slots : []).map((s) => readSlot(s, podStartMs)),
            };
        });
    return { index: indexOf(record), features: data.features ?? {}, pods };
}

function indexOf(record) {
    for (const field of INDEX_FIELDS) if (record[field] !== undefined) return { [field]: record[field] };
    return null;
}

// When each tracking event of a pod is due, in milliseconds from the first ad
// frame. An explicit offset wins; otherwise the event type decides (QUARTILES).
// Events with neither are left out. Sorted by time.
export function podSchedule(pod) {
    const out = [];
    const add = (t, baseMs, durationMs, creative) => {
        const fraction = EVENT_FRACTION[t.event];
        let atMs = null;
        if (t.offsetMs !== null) atMs = baseMs + t.offsetMs;
        else if (fraction !== undefined) atMs = baseMs + fraction * durationMs;
        if (atMs !== null) out.push({ event: t.event, atMs: Math.round(atMs), urls: t.urls, creative });
    };
    for (const t of pod.tracking) add(t, 0, pod.durationMs, pod.id);
    for (const slot of pod.slots) for (const t of slot.tracking) add(t, slot.startMs, slot.durationMs, slot.id);
    // At the same instant the pod opens before its creative and closes after it.
    const rank = (e) => (e.event === "podStart" ? -1 : e.event === "podEnd" ? 1 : 0);
    return out.sort((a, b) => a.atMs - b.atMs || rank(a) - rank(b));
}

// A stable key for one entry of a schedule, so it fires once.
export function scheduleKey(entry) {
    return `${entry.creative}:${entry.event}:${entry.atMs}`;
}

// The entries due at elapsedMs that have not fired yet. toleranceMs lets the end of
// a break fire what is "nearly" due: the break ends on the publisher's clock, which
// is a little ahead of what the player has drawn.
export function dueEvents(schedule, elapsedMs, fired, toleranceMs = 0) {
    return schedule.filter((e) => e.atMs <= elapsedMs + toleranceMs && !fired.has(scheduleKey(e)));
}

// The draft (section 7.1) asks the client to add a pseudonymous, session-scoped
// client id to each tracking request, so the beacon endpoint can count one hit per
// device per event. The record itself stays the same for every subscriber.
export function withClientId(url, clientId) {
    const u = new URL(url);
    u.searchParams.set("cid", clientId);
    return u.toString();
}

// Builds the ad creative record for one ad break: one pod envelope with one linear
// slot, in the shape of the draft's worked example (section 6). Times are in
// seconds there. `m` is the same media time as the SCTE-35 Ad Start of the break
// (draft section 5.2), so a player can match the two.
export function adCreativePodRecord(m, { podId, creativeId, durationSec, beaconBase }) {
    const beacon = (type) => `${beaconBase}/${type}?pod=${encodeURIComponent(podId)}&creative=${encodeURIComponent(creativeId)}`;
    return {
        m,
        data: {
            version: 2,
            type: "pod",
            payload: [
                {
                    id: podId,
                    duration: durationSec,
                    slots: [
                        {
                            type: "linear",
                            start: 0,
                            duration: durationSec,
                            identifiers: [{ scheme: "urn:moq-lab:creative-id", value: creativeId }],
                            tracking: ["impression", "firstQuartile", "midpoint", "thirdQuartile", "complete"].map((type) => ({
                                type,
                                urls: [beacon(type)],
                            })),
                        },
                    ],
                    tracking: ["podStart", "podEnd"].map((type) => ({ type, urls: [beacon(type)] })),
                },
            ],
            // The URLs point at the sandbox's own beacon sink, a stand-in for the
            // distributor's beacon proxy (draft section 7), which counts one hit per
            // client id.
            features: { capabilityUrls: true, perDeviceDedup: true },
        },
    };
}
