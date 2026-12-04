import assert from "node:assert/strict";
import { test } from "node:test";
import { adPublishArgs, cycleAdBroadcast } from "../sgai/ad-publish.mjs";

test("adPublishArgs reads the ad file once and publishes it under the given name", () => {
    const { ffmpeg, moq } = adPublishArgs({
        adFile: "/tmp/ad normalized.mp4",
        relayUrl: "http://127.0.0.1:4443/?jwt=a.b.c",
        broadcast: "bbb-ad-0.hang",
    });
    // The path stays one argument: no shell splits it.
    assert.equal(ffmpeg[ffmpeg.indexOf("-i") + 1], "/tmp/ad normalized.mp4");
    assert.ok(!ffmpeg.includes("-stream_loop"));
    assert.equal(ffmpeg.at(-1), "-");
    assert.deepEqual(moq, ["--connect", "http://127.0.0.1:4443/?jwt=a.b.c", "--broadcast", "bbb-ad-0.hang", "import", "fmp4"]);
});

test("cycleAdBroadcast puts the cycle number before .hang", () => {
    assert.equal(cycleAdBroadcast("bbb-ad.hang", 0), "bbb-ad-0.hang");
    assert.equal(cycleAdBroadcast("bbb-ad.hang", 12), "bbb-ad-12.hang");
});

test("cycleAdBroadcast appends the cycle number when there is no .hang suffix", () => {
    assert.equal(cycleAdBroadcast("ads", 3), "ads-3");
});
