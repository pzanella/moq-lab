import assert from "node:assert/strict";
import { test } from "node:test";
import {
    AD_CREATIVE_EVENT_TYPE,
    adCreativePodRecord,
    dueEvents,
    podSchedule,
    QUARTILES,
    readCreativeRecord,
    scheduleKey,
    validateCreativeRecord,
    withClientId,
} from "../lib/ad-tracking.mjs";

// The worked example of draft-riedl-moq-ad-creative-signaling-00 section 6
// (verification entry left out: it is not read here).
const WORKED_EXAMPLE = {
    m: 480500,
    data: {
        version: 2,
        type: "pod",
        payload: [
            {
                duration: 45.045,
                slots: [
                    {
                        type: "linear",
                        start: 0.0,
                        duration: 30.03,
                        identifiers: [{ scheme: "urn:smpte:ul:060E2B34.01040101.01200900.00000000", value: "ABCD1234567H" }],
                        tracking: [
                            { type: "impression", urls: ["https://beacons.example.net/c/7f3a92/imp"] },
                            { type: "firstQuartile", urls: ["https://beacons.example.net/c/7f3a92/q1"] },
                            { type: "midpoint", urls: ["https://beacons.example.net/c/7f3a92/q2"] },
                            { type: "thirdQuartile", urls: ["https://beacons.example.net/c/7f3a92/q3"] },
                            { type: "complete", urls: ["https://beacons.example.net/c/7f3a92/done"] },
                        ],
                    },
                    {
                        type: "linear",
                        start: 30.03,
                        duration: 15.015,
                        identifiers: [{ scheme: "urn:com:example:ads:id", value: "972c79e1-2363-403e-9287-a0fa4323c389" }],
                        $remote: { tracking: "https://beacons.example.net/c/9d41c7/trk" },
                    },
                ],
                tracking: [
                    { type: "podStart", urls: ["https://beacons.example.net/c/p8842/start"] },
                    { type: "podEnd", urls: ["https://beacons.example.net/c/p8842/end"] },
                ],
            },
        ],
        features: { remoteFields: true },
    },
};

// The minimal conforming record of the draft's appendix (milliseconds, the other
// tracking shape).
const APPENDIX_EXAMPLE = {
    m: 60000,
    data: {
        version: 2,
        type: "pod",
        payload: [
            {
                id: "brk-947",
                startTime: 60000,
                duration: 30030,
                slots: [
                    {
                        id: "ad-32600921",
                        index: 0,
                        startTime: 60000,
                        duration: 30030,
                        trackingEvents: [
                            { event: "start", startTime: 0, urls: ["https://aip.example/9f2c/start"] },
                            { event: "firstQuartile", startTime: 7507, urls: ["https://aip.example/9f2c/firstQuartile"] },
                            { event: "midpoint", startTime: 15015, urls: ["https://aip.example/9f2c/midpoint"] },
                            { event: "thirdQuartile", startTime: 22522, urls: ["https://aip.example/9f2c/thirdQuartile"] },
                            { event: "complete", startTime: 30030, urls: ["https://aip.example/9f2c/complete"] },
                        ],
                    },
                ],
            },
        ],
        features: { capabilityUrls: true, perDeviceDedup: true },
    },
};

test("the draft's own examples are valid", () => {
    assert.equal(validateCreativeRecord(WORKED_EXAMPLE), null);
    assert.equal(validateCreativeRecord(APPENDIX_EXAMPLE), null);
});

test("each invalid test vector of the draft is refused for its own reason", () => {
    const envelope = APPENDIX_EXAMPLE.data;
    const cases = {
        "two-index-fields": { m: 1, t: 2, data: envelope },
        "no-index-field": { data: envelope },
        "missing-data": { m: 1 },
        "v1-bare-payload": { m: 1, data: envelope.payload[0] },
        "wrong-envelope-version": { m: 1, data: { ...envelope, version: 1 } },
        "unknown-envelope-type": { m: 1, data: { ...envelope, type: "break" } },
    };
    for (const [reason, record] of Object.entries(cases)) {
        assert.equal(validateCreativeRecord(record), reason, reason);
        assert.equal(readCreativeRecord(record), null, reason);
    }
});

test("worked example: times in seconds, quartiles from the event type, $remote slot has no timed events", () => {
    const { index, pods } = readCreativeRecord(WORKED_EXAMPLE);
    assert.deepEqual(index, { m: 480500 });
    const [pod] = pods;
    assert.equal(pod.durationMs, 45045);
    assert.equal(pod.slots[1].startMs, 30030);
    assert.deepEqual(pod.slots[1].remote, { tracking: "https://beacons.example.net/c/9d41c7/trk" });

    const schedule = podSchedule(pod).map((e) => [e.event, e.atMs]);
    assert.deepEqual(schedule, [
        ["podStart", 0],
        ["impression", 0],
        ["firstQuartile", 7508],
        ["midpoint", 15015],
        ["thirdQuartile", 22523],
        ["complete", 30030],
        ["podEnd", 45045],
    ]);
});

test("appendix example: explicit startTime offsets in milliseconds win", () => {
    const [pod] = readCreativeRecord(APPENDIX_EXAMPLE).pods;
    assert.equal(pod.slots[0].startMs, 0);
    const schedule = podSchedule(pod).map((e) => [e.event, e.atMs, e.creative]);
    assert.deepEqual(schedule, [
        ["start", 0, "ad-32600921"],
        ["firstQuartile", 7507, "ad-32600921"],
        ["midpoint", 15015, "ad-32600921"],
        ["thirdQuartile", 22522, "ad-32600921"],
        ["complete", 30030, "ad-32600921"],
    ]);
});

test("tracking URLs that are not http(s) are dropped", () => {
    const record = structuredClone(APPENDIX_EXAMPLE);
    record.data.payload[0].slots[0].trackingEvents[0].urls = ["javascript:alert(1)"];
    const events = podSchedule(readCreativeRecord(record).pods[0]).map((e) => e.event);
    assert.ok(!events.includes("start"));
});

test("dueEvents: fires each entry once, the tolerance lets the end of a break catch 'complete'", () => {
    const schedule = podSchedule(readCreativeRecord(APPENDIX_EXAMPLE).pods[0]);
    const fired = new Set();
    const fire = (ms, tolerance) => {
        const due = dueEvents(schedule, ms, fired, tolerance);
        for (const e of due) fired.add(scheduleKey(e));
        return due.map((e) => e.event);
    };
    assert.deepEqual(fire(0), ["start"]);
    assert.deepEqual(fire(16000), ["firstQuartile", "midpoint"]);
    assert.deepEqual(fire(16000), []);
    // The break ends at 29 s on the publisher's clock: complete (30.03 s) still fires.
    assert.deepEqual(fire(29000, 1500), ["thirdQuartile", "complete"]);
});

test("the publisher's record is valid, carries the break's m and reads back", () => {
    const record = adCreativePodRecord(45000, {
        podId: "po-1000",
        creativeId: "ad-2000",
        durationSec: 9.5,
        beaconBase: "http://localhost:8080/beacon",
    });
    assert.equal(validateCreativeRecord(record), null);
    assert.equal(record.m, 45000);
    const [pod] = readCreativeRecord(record).pods;
    assert.equal(pod.id, "po-1000");
    assert.equal(pod.slots[0].id, "ad-2000");
    const schedule = podSchedule(pod);
    assert.deepEqual(
        schedule.map((e) => e.event),
        ["podStart", "impression", "firstQuartile", "midpoint", "thirdQuartile", "complete", "podEnd"],
    );
    const complete = schedule.find((e) => e.event === "complete");
    assert.equal(complete.atMs, 9500);
    assert.equal(complete.urls[0], "http://localhost:8080/beacon/complete?pod=po-1000&creative=ad-2000");
});

test("withClientId adds the client id and keeps the rest of the URL", () => {
    assert.equal(
        withClientId("http://localhost:8080/beacon/midpoint?pod=po-1&creative=ad-2", "abc123"),
        "http://localhost:8080/beacon/midpoint?pod=po-1&creative=ad-2&cid=abc123",
    );
});

test("quartile fractions and the event type URN", () => {
    assert.deepEqual(
        QUARTILES.map((q) => q.fraction),
        [0, 0.25, 0.5, 0.75, 1],
    );
    assert.equal(AD_CREATIVE_EVENT_TYPE, "urn:svta:advertising-wg:ad-creative-signaling");
});
