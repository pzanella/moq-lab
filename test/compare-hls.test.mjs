import assert from "node:assert/strict";
import { test } from "node:test";
import { compareLatency, hlsLatency } from "../dashboard/src/lib/format.js";

test("hlsLatency corrects for the clock offset and the ingest start lag", () => {
    // The frame on screen is stamped 10:00:00.000. The browser says 10:00:06.000 but
    // is 200 ms behind the container, and the first frame reached `moq import` 450 ms late.
    const playingDateMs = Date.UTC(2026, 0, 1, 10, 0, 0);
    const nowMs = playingDateMs + 6000;
    assert.equal(hlsLatency({ nowMs, clockOffsetMs: 200, playingDateMs, startLagMs: 450 }), 6650);
});

test("hlsLatency works before the clock offset and start lag are known", () => {
    assert.equal(hlsLatency({ nowMs: 5000, clockOffsetMs: null, playingDateMs: 1000, startLagMs: null }), 4000);
});

test("compareLatency gives the ratio and the gap", () => {
    assert.deepEqual(compareLatency(300, 9000), { ratio: 30, behindMs: 8700 });
});

test("compareLatency waits for both values", () => {
    assert.equal(compareLatency(null, 9000), null);
    assert.equal(compareLatency(300, undefined), null);
    assert.equal(compareLatency(0, 9000), null);
});
