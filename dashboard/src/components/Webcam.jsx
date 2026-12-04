import "@moq/publish/element";
import { useCallback, useEffect, useRef, useState } from "react";
import { relayUrlFor } from "../lib/api.js";
import { fixed, grade, THRESHOLDS } from "../lib/format.js";
import { captureToScreenMs, viaRelay, webcamBroadcast } from "../lib/live.js";
import { Card, Stat } from "./Card.jsx";
import { Watch } from "./Player.jsx";
import { StatusBadge } from "./Status.jsx";

// The readout moves a little with every frame; a few updates a second is enough.
const LATENCY_UPDATE_MS = 250;
const ERROR_POLL_MS = 500;

// "Go live from webcam": publishes this browser's camera to the relay with
// @moq/publish, as its own broadcast, and plays it back next to the preview
// with @moq/watch, so you see yourself through MoQ in real time. localhost is a
// secure context, so the browser allows the camera without HTTPS.
export function Webcam({ config, relayUrl }) {
    const [on, setOn] = useState(false);
    const [error, setError] = useState(null);
    const [latency, setLatency] = useState(null);
    const [playing, setPlaying] = useState(false);
    const publishRef = useRef(null);
    const lastUpdate = useRef(0);
    const name = webcamBroadcast(config.broadcast);
    // Publish to the relay the stream itself goes to (the origin with --cluster);
    // play back from the same relay as the main player.
    const publishUrl = relayUrlFor(config);
    const playUrl = viaRelay(relayUrl);

    // The element reports a refused or missing camera on its source's error
    // signal (NotAllowedError, NotFoundError). Checked with a timer instead of
    // signal subscriptions: the source object changes while the camera starts.
    useEffect(() => {
        if (!on) return;
        const timer = setInterval(() => {
            const err = publishRef.current?.sources.video.peek()?.out?.error?.peek();
            setError(err ? `${err.name}: ${err.message}` : null);
        }, ERROR_POLL_MS);
        return () => clearInterval(timer);
    }, [on]);

    useEffect(() => {
        if (on) return;
        setError(null);
        setLatency(null);
        setPlaying(false);
    }, [on]);

    const onFrame = useCallback((frame) => {
        const now = performance.now();
        if (now - lastUpdate.current < LATENCY_UPDATE_MS) return;
        lastUpdate.current = now;
        setLatency(captureToScreenMs(frame.timestamp, now));
    }, []);

    // A viewer token can't publish. Keep the card, so the feature is not a mystery.
    if (config.jwt) {
        return (
            <Card title="Go live from webcam" subtitle="Publish this browser's camera as its own MoQ broadcast">
                <p className="text-xs text-ink-3">
                    Not available with --auth: the dashboard only has a subscribe-only token.
                </p>
            </Card>
        );
    }

    return (
        <Card
            title="Go live from webcam"
            subtitle={`Publishes this browser's camera as ${name} with @moq/publish, and plays it back through the relay`}
            aside={
                <div className="flex flex-wrap items-center gap-2">
                    {on && (
                        <StatusBadge status={error ? "critical" : playing ? "good" : "warning"} pulse={!error}>
                            {error ? "Camera error" : playing ? "Live" : "Starting"}
                        </StatusBadge>
                    )}
                    <button
                        type="button"
                        onClick={() => setOn((v) => !v)}
                        className={`rounded-md border px-2.5 py-1 text-xs hover:text-ink ${on ? "border-critical/40 bg-critical/10 text-ink" : "border-line bg-surface-2 text-ink-2"}`}
                    >
                        {on ? "Stop webcam" : "Go live from webcam"}
                    </button>
                </div>
            }
        >
            {on ? (
                <div className="flex flex-col gap-3">
                    {error && (
                        <p className="rounded-lg border border-critical/40 bg-critical/10 px-4 py-2.5 font-mono text-xs text-ink-2">
                            {error}
                        </p>
                    )}
                    <div className="grid gap-4 lg:grid-cols-2">
                        <figure className="flex flex-col gap-1.5">
                            <figcaption className="text-[11px] font-medium tracking-wider text-ink-3 uppercase">
                                Camera (local preview)
                            </figcaption>
                            <div className="overflow-hidden rounded-lg border border-line bg-black">
                                {/* muted: no microphone, so no permission prompt for it and no echo.
                                    A real boolean: React 19 sets it as the element's property,
                                    and a string "" would read as false: the element then also
                                    asks for the microphone and waits for it before it announces. */}
                                <moq-publish ref={publishRef} url={publishUrl} name={name} source="camera" muted={true}>
                                    <video className="block aspect-video w-full" muted autoPlay playsInline />
                                </moq-publish>
                            </div>
                        </figure>
                        <figure className="flex flex-col gap-1.5">
                            <figcaption className="text-[11px] font-medium tracking-wider text-ink-3 uppercase">
                                Through the relay (@moq/watch)
                            </figcaption>
                            <div className="overflow-hidden rounded-lg border border-line bg-black">
                                <Watch
                                    url={playUrl}
                                    name={name}
                                    muted
                                    paused={false}
                                    onFirstFrame={() => setPlaying(true)}
                                    onFrame={onFrame}
                                />
                            </div>
                        </figure>
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <Stat
                            label="Capture to screen"
                            value={fixed(latency, 0)}
                            unit="ms"
                            status={grade(latency, ...THRESHOLDS.latency)}
                            hint="Camera frame captured to frame drawn: encode, relay, decode"
                        />
                        <p className="self-center text-[11px] text-ink-3">
                            The player only plays while it is on screen. Wave at the camera and compare the two views. Both run on this page, on one clock, so the
                            number needs no clock correction. The camera sensor and the screen add a few more ms.
                        </p>
                    </div>
                </div>
            ) : (
                <p className="text-xs text-ink-3">
                    Click the button and allow the camera. Nothing is recorded: the frames only go to the relay in
                    this container.
                </p>
            )}
        </Card>
    );
}
