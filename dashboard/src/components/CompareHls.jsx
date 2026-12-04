import Hls from "hls.js";
import { useEffect, useRef, useState } from "react";
import { compareLatency, DASH, grade, hlsLatency, THRESHOLDS } from "../lib/format.js";
import { Card } from "./Card.jsx";
import { Watch } from "./Player.jsx";
import { StatusLine } from "./Status.jsx";

const HLS_SAMPLE_MS = 500;

// stream.sh --compare-hls: the same live stream played twice, over MoQ and over
// HLS, each with its latency. The HLS copy comes from `moq export hls` in the
// container, played with hls.js on its default settings: a typical HLS setup,
// not one tuned for low latency.
export function CompareHls({ broadcast, relayUrl, hlsUrl, moqLatency, clockOffset, startLagMs }) {
    const { videoRef, latency: hlsLatency } = useHls(hlsUrl, clockOffset, startLagMs);

    return (
        <Card title="MoQ vs HLS" subtitle={`The same live broadcast (${broadcast}), two ways`}>
            <div className="grid gap-4 md:grid-cols-2">
                <Side
                    name="MoQ"
                    detail="@moq/watch over WebTransport"
                    latency={moqLatency}
                    hint="From the source to this browser. Excludes decode and render."
                >
                    <Watch url={relayUrl} name={broadcast} muted paused={false} onFirstFrame={() => {}} />
                </Side>
                <Side
                    name="HLS"
                    detail="hls.js, default settings, one segment per GOP"
                    latency={hlsLatency}
                    hint="From the source to the frame on screen (EXT-X-PROGRAM-DATE-TIME)."
                >
                    <video ref={videoRef} muted playsInline className="block aspect-video w-full" />
                </Side>
            </div>
            <Summary moq={moqLatency} hls={hlsLatency} />
        </Card>
    );
}

function Side({ name, detail, latency, hint, children }) {
    const status = grade(latency, ...THRESHOLDS.latency);
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="flex items-baseline justify-between gap-3">
                <span className="text-sm font-semibold text-ink">{name}</span>
                <span className="truncate text-xs text-ink-3">{detail}</span>
            </div>
            <div className="overflow-hidden rounded-lg border border-line bg-black">{children}</div>
            <div className="flex flex-col items-center gap-2 rounded-lg border border-line bg-surface-2/60 p-4">
                <span className="text-[11px] font-medium tracking-wider text-ink-3 uppercase">Latency</span>
                <span className="flex items-baseline gap-2">
                    <span className="font-mono text-5xl font-medium tracking-tight text-ink tabular-nums">
                        {seconds(latency)}
                    </span>
                    <span className="text-sm text-ink-3">s</span>
                </span>
                <StatusLine status={status} />
                <span className="text-center text-[11px] text-ink-3">{hint}</span>
            </div>
        </div>
    );
}

function Summary({ moq, hls }) {
    const diff = compareLatency(moq, hls);
    if (!diff) {
        return <p className="mt-4 text-center text-sm text-ink-3">Waiting for both players to show a latency...</p>;
    }
    const { ratio, behindMs } = diff;
    return (
        <p className="mt-4 text-center text-lg text-ink">
            {ratio >= 1.5 ? (
                <>
                    HLS is <span className="font-mono font-semibold">{ratio.toFixed(0)}×</span> slower,{" "}
                </>
            ) : (
                "HLS is "
            )}
            <span className="font-mono font-semibold">{seconds(behindMs)}&nbsp;s</span> behind MoQ.
        </p>
    );
}

function seconds(ms) {
    return ms === null || ms === undefined ? DASH : (ms / 1000).toFixed(2);
}

// Plays `url` with hls.js and samples the HLS latency (see hlsLatency). hls.js
// reads the playing frame's time from EXT-X-PROGRAM-DATE-TIME, which
// `moq export hls` takes from the catalog's clock, the same clock the MoQ
// figure uses.
function useHls(url, clockOffset, startLagMs) {
    const videoRef = useRef(null);
    const [latency, setLatency] = useState(null);
    const clocks = useRef({ clockOffset, startLagMs });
    clocks.current = { clockOffset, startLagMs };

    useEffect(() => {
        const video = videoRef.current;
        if (!Hls.isSupported()) return;
        const hls = new Hls();
        hls.loadSource(url);
        hls.attachMedia(video);
        // Muted, so the browser allows autoplay.
        hls.on(Hls.Events.MANIFEST_PARSED, () => video.play().catch(() => {}));

        const timer = setInterval(() => {
            const playing = hls.playingDate;
            if (!playing || video.paused) return setLatency(null);
            const { clockOffset: clockOffsetMs, startLagMs } = clocks.current;
            setLatency(hlsLatency({ nowMs: Date.now(), clockOffsetMs, playingDateMs: playing.getTime(), startLagMs }));
        }, HLS_SAMPLE_MS);

        return () => {
            clearInterval(timer);
            hls.destroy();
        };
    }, [url]);

    return { videoRef, latency };
}
