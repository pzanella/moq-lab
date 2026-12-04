// Live ingest (stream.sh --live) and the "Go live from webcam" card. Pure, so
// test/live.test.mjs can check it without a browser.

// The URLs to put in OBS or ffmpeg. moq-cli's listeners ignore the RTMP app and
// stream key and the SRT stream id, but SRT refuses a push with no stream id
// at all, so the URL carries one.
export function ingestUrls(host, live) {
    if (!live) return null;
    return {
        rtmp: `rtmp://${host}:${live.rtmpPort}/live`,
        srt: `srt://${host}:${live.srtPort}?streamid=live`,
    };
}

// The webcam gets its own broadcast next to the main one: bbb.hang (or
// bbb.multi.hang) becomes bbb-webcam.hang.
export function webcamBroadcast(broadcast) {
    return `${broadcast.replace(/(\.multi)?\.hang$/, "")}-webcam.hang`;
}

// <moq-publish> and <moq-watch> share one connection per URL, and a watcher on
// the publisher's URL reads the broadcast straight from the page, never from the
// relay. A different URL (the relay ignores the extra query parameter) gives
// the player its own session, so the frames make the full trip.
export function viaRelay(url) {
    const u = new URL(url);
    u.searchParams.set("loop", "relay");
    return u.toString();
}

// Capture to screen, in ms. @moq/publish stamps each camera frame with
// performance.now() (in microseconds) when it is captured, and the player keeps
// that timestamp, so on the same page the difference is the time from capture
// to the frame drawn: encode, relay, decode, and the player's buffer. The camera
// sensor and the display add a little more that the page can't see. Anything
// outside 0-10 s is a timestamp from another clock, not a latency.
export function captureToScreenMs(frameTimestampUs, nowMs) {
    if (!Number.isFinite(frameTimestampUs) || !Number.isFinite(nowMs)) return null;
    const ms = nowMs - frameTimestampUs / 1000;
    return ms >= 0 && ms <= 10000 ? ms : null;
}
