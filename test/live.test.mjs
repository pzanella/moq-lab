import assert from "node:assert/strict";
import { test } from "node:test";
import { captureToScreenMs, ingestUrls, viaRelay, webcamBroadcast } from "../dashboard/src/lib/live.js";

test("ingestUrls: RTMP and SRT URLs on the host ports, SRT with a stream id", () => {
    assert.deepEqual(ingestUrls("localhost", { rtmpPort: 1935, srtPort: 9000 }), {
        rtmp: "rtmp://localhost:1935/live",
        srt: "srt://localhost:9000?streamid=live",
    });
    assert.equal(ingestUrls("localhost", null), null);
});

test("webcamBroadcast: its own broadcast next to the main one", () => {
    assert.equal(webcamBroadcast("live.hang"), "live-webcam.hang");
    assert.equal(webcamBroadcast("bbb.multi.hang"), "bbb-webcam.hang");
});

test("viaRelay: another URL for the same relay, the JWT kept", () => {
    assert.equal(viaRelay("http://localhost:4443/"), "http://localhost:4443/?loop=relay");
    assert.equal(viaRelay("http://localhost:4443/?jwt=abc"), "http://localhost:4443/?jwt=abc&loop=relay");
});

test("captureToScreenMs: now minus the capture timestamp, only when plausible", () => {
    assert.equal(captureToScreenMs(1_000_000, 1080), 80);
    // A timestamp from another clock (or the future) is not a latency.
    assert.equal(captureToScreenMs(5_000_000, 1000), null);
    assert.equal(captureToScreenMs(0, 60_000), null);
    assert.equal(captureToScreenMs(undefined, 1000), null);
});
