// Command lines for one ad publish: `ffmpeg` reads the ad file once, from its
// first frame, and writes fMP4 to stdout; `moq import fmp4` reads that from
// stdin and publishes it to the relay. ad-decisioning-publisher.mjs starts the
// two processes itself and connects them with a pipe. This keeps the argument
// lists free of shell quoting, so a broadcast name or URL is passed as it is.
//
// cycleAdBroadcast() below names the broadcast of each ad break.
//
// Kept in its own module (no side effects) so test/ad-publish.test.mjs can
// check it without a relay.

/**
 * @param {{ adFile: string, relayUrl: string, broadcast: string }} options
 * @returns {{ ffmpeg: string[], moq: string[] }} argv for each process, without the program name
 */
export function adPublishArgs({ adFile, relayUrl, broadcast }) {
    return {
        // -re: send in real time, like a live stream. -frag_duration 1000 (1 ms)
        // gives one fragment per sample, same as the content in run-stream.sh.
        ffmpeg: [
            "-hide_banner", "-v", "quiet", "-re", "-i", adFile, "-c", "copy",
            "-f", "mp4", "-movflags", "cmaf+separate_moof+delay_moov+skip_trailer", "-frag_duration", "1000", "-",
        ],
        moq: ["--connect", relayUrl, "--broadcast", broadcast, "import", "fmp4"],
    };
}

// Each ad break gets its own broadcast name (e.g. "bbb-ad.hang" becomes
// "bbb-ad-3.hang" for cycle 3) instead of reusing one name across a stop and
// restart: an old moq session can stay on the relay for a while after its ad
// ends, and must never be confused with the new one. The ".hang" suffix (hang's
// catalog-format convention) stays at the end, so each name is well formed.
/**
 * @param {string} base - the --ad-broadcast name
 * @param {number} cycle - the ad break number, from 0
 */
export function cycleAdBroadcast(base, cycle) {
    return base.replace(/(\.hang)?$/, (suffix) => `-${cycle}${suffix}`);
}
