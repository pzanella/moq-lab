import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Card, Stat } from "./components/Card.jsx";
import { LineChart } from "./components/LineChart.jsx";
import { LiveIngest } from "./components/LiveIngest.jsx";
import { LogStream } from "./components/LogStream.jsx";
import { Network } from "./components/Network.jsx";
import { Player } from "./components/Player.jsx";
import { Relay, useRelay } from "./components/Relay.jsx";
import { StatusBadge } from "./components/Status.jsx";
import { fetchConfig, measureClockOffset, relayUrlFor, subscribeEvents } from "./lib/api.js";
import { playerEdge } from "./lib/cluster.js";
import { DASH, duration, fixed, grade, gradeFps, mbps, THRESHOLDS } from "./lib/format.js";
import { StreamMonitor } from "./lib/monitor.js";
import { DEFAULT_IETF_VERSION, forcedProtocol, protocolLabel, withForcedProtocol } from "./lib/protocol.js";
import { forcesWebSocket, transportLabel, withForcedWebSocket } from "./lib/transport.js";

// Loaded only with --compare-hls, so hls.js stays out of the main bundle.
const CompareHls = lazy(() => import("./components/CompareHls.jsx").then((m) => ({ default: m.CompareHls })));
// @moq/publish (and its encoders) nearly doubles the bundle, so it loads after the page.
const Webcam = lazy(() => import("./components/Webcam.jsx").then((m) => ({ default: m.Webcam })));

const MAX_LOG_LINES = 2000;
const CLOCK_RESYNC_MS = 30000;

const MODE_LABEL = {
    base: "No ads",
    ssai: "SSAI",
    csai: "CSAI · SCTE-35",
    sgai: "SGAI · Event Timeline",
    live: "Live ingest · RTMP/SRT",
};

const CONNECTION = {
    connecting: { status: "warning", label: "Connecting" },
    waiting: { status: "warning", label: "Waiting for broadcast" },
    live: { status: "good", label: "Live" },
    reconnecting: { status: "critical", label: "Reconnecting" },
};

// main.jsx already acted on it; read once, a toggle reloads the page.
const FORCED_WEBSOCKET = forcesWebSocket(window.location.search);
const FORCED_PROTOCOL = forcedProtocol(window.location.search);

export default function App() {
    const [config, setConfig] = useState(null);
    const [configError, setConfigError] = useState(null);
    const [snapshot, setSnapshot] = useState(null);
    const [lines, setLines] = useState([]);
    const [eventsConnected, setEventsConnected] = useState(false);
    const [ingestSeen, setIngestSeen] = useState(false);
    const [clockOffset, setClockOffset] = useState(null);
    const [startLagMs, setStartLagMs] = useState(null);
    const monitorRef = useRef(null);
    const pendingLines = useRef([]);
    const latestIngest = useRef(null);
    const latestClockOffset = useRef(null);
    const [relay, setRelay] = useRelay(Boolean(config));
    // stream.sh --cluster: the edge this page plays from. It starts on edge 1 and
    // moves when its edge stops (see lib/cluster.js).
    const [edge, setEdge] = useState(1);
    const edgePort = config?.cluster?.edges.find((e) => e.id === edge)?.port;
    const relayUrl = config ? relayUrlFor(config, edgePort) : null;

    useEffect(() => {
        if (config?.cluster) setEdge((current) => playerEdge(relay?.nodes, current));
    }, [config, relay]);

    useEffect(() => {
        fetchConfig().then(setConfig, (err) => setConfigError(err.message));
    }, []);

    useEffect(() => {
        if (!config) return;
        const monitor = new StreamMonitor({
            relayUrl,
            broadcast: config.broadcast,
            onSnapshot: setSnapshot,
        });
        // The server sends the ingest clock once on connect and then only when it
        // changes, and it soon stops changing. That first sample often arrives
        // before the config, so hand it to the new monitor here.
        if (latestIngest.current) monitor.setIngest(latestIngest.current);
        // Same for the clock offset: it is measured only every CLOCK_RESYNC_MS, so
        // a monitor made later (a new edge in --cluster) would count latency with
        // no offset until the next sync.
        if (latestClockOffset.current !== null) monitor.setClockOffset(latestClockOffset.current);
        monitorRef.current = monitor;
        return () => monitor.close();
    }, [config, relayUrl]);

    // Log lines can arrive in bursts (startup, ffmpeg errors); batch them into one
    // render per animation frame instead of one per line.
    useEffect(() => {
        let frame = 0;
        const flush = () => {
            frame = 0;
            const batch = pendingLines.current;
            pendingLines.current = [];
            setLines((prev) => {
                const next = prev.concat(batch);
                return next.length > MAX_LOG_LINES ? next.slice(-MAX_LOG_LINES) : next;
            });
        };
        return subscribeEvents({
            onStatus: setEventsConnected,
            onLog: (line) => {
                pendingLines.current.push(line);
                if (!frame) frame = requestAnimationFrame(flush);
            },
            onIngest: (sample) => {
                setIngestSeen(true);
                latestIngest.current = sample;
                setStartLagMs(sample.startLagMs);
                monitorRef.current?.setIngest(sample);
            },
        });
    }, []);

    useEffect(() => {
        let cancelled = false;
        const sync = () =>
            measureClockOffset().then(
                ({ offset }) => {
                    if (cancelled) return;
                    latestClockOffset.current = offset;
                    setClockOffset(offset);
                    monitorRef.current?.setClockOffset(offset);
                },
                () => {},
            );
        sync();
        const timer = setInterval(sync, CLOCK_RESYNC_MS);
        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    }, []);

    const onRendition = useCallback((e) => monitorRef.current?.setRendition(e.target.value), []);

    if (configError) {
        return (
            <Shell>
                <div className="rounded-xl border border-critical/40 bg-critical/10 p-5 text-sm text-ink-2">
                    Could not reach the dashboard server ({configError}). Is the container still running?
                </div>
            </Shell>
        );
    }

    const s = snapshot ?? { connection: { state: "connecting" }, history: [], renditions: [] };
    const conn = CONNECTION[s.connection.state] ?? CONNECTION.connecting;
    const live = s.connection.state === "live";
    const transport = transportLabel(s.connection.transport);
    // WebSocket works, but it is the fallback: TCP adds head-of-line blocking.
    const transportStatus = !transport ? "idle" : s.connection.transport === "websocket" ? "warning" : "good";
    const protocol = protocolLabel(s.connection.version);
    // Both families work with this relay, so both are green; the label tells them apart.
    const protocolStatus = protocol ? "good" : "idle";

    const rttStatus = grade(s.rtt, ...THRESHOLDS.rtt);
    const lossStatus = grade(s.loss, ...THRESHOLDS.loss);
    const jitterStatus = grade(s.jitter, ...THRESHOLDS.jitter);
    const latencyStatus = grade(s.latency, ...THRESHOLDS.latency);
    const fpsStatus = gradeFps(s.fps, s.video?.nominalFps);
    // stream.sh --format, as the catalog reports it. A container @moq/watch can't
    // decode is shown in red, not hidden: the player would stay black.
    const format = s.format ?? null;
    const formatStatus = !format ? "idle" : format.playable ? "good" : "critical";
    const formatHint = !format
        ? undefined
        : format.playable
          ? `${format.spec ?? "Mixed containers"} · plays in @moq/watch`
          : "@moq/watch can't play this container";

    const latencyHint = !eventsConnected
        ? "Dashboard server unreachable"
        : !ingestSeen
          ? "Waiting for the ingest clock"
          : "Publisher ingest to browser arrival";

    return (
        <Shell>
            <header className="flex flex-wrap items-end justify-between gap-4">
                <div className="min-w-0">
                    <p className="font-mono text-xs text-ink-3">moq-lab / dashboard</p>
                    <h1 className="mt-1 truncate font-mono text-2xl font-semibold tracking-tight">
                        {config?.broadcast ?? DASH}
                    </h1>
                    <p className="mt-1 text-xs text-ink-3">
                        {config ? relayUrlFor({ ...config, jwt: null }, edgePort) : DASH}
                        {config?.cluster && ` · edge ${edge}`}
                        {s.connection.version && ` · ${s.connection.version}`}
                        {live && s.connection.liveSince && ` · up ${duration(Date.now() - s.connection.liveSince)}`}
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    {config && (
                        <span className="rounded-full border border-line bg-surface px-2.5 py-1 text-xs text-ink-2">
                            {MODE_LABEL[config.mode] ?? config.mode}
                            {config.abrLadder && " · ABR ladder"}
                            {config.jwt && " · JWT"}
                        </span>
                    )}
                    <StatusBadge status={conn.status} pulse>
                        {conn.label}
                    </StatusBadge>
                    <StatusBadge status={transportStatus}>Transport: {transport ?? "none yet"}</StatusBadge>
                    <StatusBadge status={protocolStatus}>Protocol: {protocol ?? "none yet"}</StatusBadge>
                    <span title={formatHint}>
                        <StatusBadge status={formatStatus}>
                            Format: {format?.label ?? "none yet"}
                            {format && !format.playable && " · not playable in @moq/watch"}
                        </StatusBadge>
                    </span>
                    {/* A full reload: the switch must act before any session connects.
                        These are links, not toggle buttons, so no aria-pressed: the
                        link text already says if the switch is on. */}
                    <a
                        href={withForcedWebSocket(window.location.href, !FORCED_WEBSOCKET)}
                        title="Reload the page with or without ?transport=websocket"
                        className={`rounded-md border px-2.5 py-1 text-xs hover:text-ink ${FORCED_WEBSOCKET ? "border-warning/40 bg-warning/10 text-ink" : "border-line bg-surface-2 text-ink-2"}`}
                    >
                        {FORCED_WEBSOCKET ? "WebSocket forced · undo" : "Force WebSocket"}
                    </a>
                    <a
                        href={withForcedProtocol(window.location.href, FORCED_PROTOCOL ? null : DEFAULT_IETF_VERSION)}
                        title={`Reload the page with or without ?protocol=${FORCED_PROTOCOL ?? DEFAULT_IETF_VERSION}`}
                        className={`rounded-md border px-2.5 py-1 text-xs hover:text-ink ${FORCED_PROTOCOL ? "border-warning/40 bg-warning/10 text-ink" : "border-line bg-surface-2 text-ink-2"}`}
                    >
                        {FORCED_PROTOCOL ? `${protocolLabel(FORCED_PROTOCOL)} forced · undo` : "Force IETF draft"}
                    </a>
                </div>
            </header>

            {s.connection.error && !live && (
                <p className="rounded-lg border border-critical/40 bg-critical/10 px-4 py-2.5 font-mono text-xs text-ink-2">
                    {s.connection.error}
                </p>
            )}

            {/* With --compare-hls the side-by-side view takes the player's place, so the
                page doesn't play the MoQ stream twice. */}
            {config?.hls ? (
                <Suspense>
                    <CompareHls
                        broadcast={config.broadcast}
                        relayUrl={relayUrl}
                        hlsUrl={config.hls}
                        moqLatency={s.latency}
                        clockOffset={clockOffset}
                        startLagMs={startLagMs}
                    />
                </Suspense>
            ) : (
                config && <Player config={config} relayUrl={relayUrl} video={s.video} />
            )}

            {config?.live && <LiveIngest live={config.live} />}

            {config && (
                <Suspense>
                    <Webcam config={config} relayUrl={relayUrl} />
                </Suspense>
            )}

            {config?.netem && <Network profiles={config.netem} />}

            {config && <Relay relay={relay} onRelay={setRelay} playerEdge={config.cluster ? edge : undefined} />}

            <Card title="Transport & QUIC" subtitle="Measured on this browser's own MoQ session to the relay">
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
                    <Stat
                        label="Connection"
                        value={conn.label}
                        status={conn.status}
                        statusLabel={transport ?? "No session"}
                        hint={s.connection.version ?? undefined}
                    />
                    <Stat
                        label="RTT"
                        value={fixed(s.rtt, 1)}
                        unit="ms"
                        status={rttStatus}
                        hint={s.rttSource ?? (live ? "Not reported by this browser" : undefined)}
                    />
                    <Stat
                        label="Packet loss"
                        value={fixed(s.loss, 2)}
                        unit="%"
                        status={lossStatus}
                        hint={s.loss !== null && s.loss !== undefined ? "Uplink, QUIC-declared lost" : live ? "Needs WebTransport stats" : undefined}
                    />
                    <Stat
                        label="Jitter"
                        value={fixed(s.jitter, 1)}
                        unit="ms"
                        status={jitterStatus}
                        hint="Video inter-arrival, RFC 3550"
                    />
                    <Stat
                        label="Bitrate"
                        value={fixed(s.bitrate, 2)}
                        unit="Mbps"
                        status={live ? "good" : "idle"}
                        statusLabel={live ? "Receiving" : "Idle"}
                        hint={s.bitrateSource ?? undefined}
                    />
                </div>
                <div className="mt-3 grid gap-3 lg:grid-cols-2">
                    <LineChart title="Received bitrate" unit="Mbps" field="bitrate" digits={2} history={s.history} />
                    <LineChart
                        title="Round-trip time"
                        unit="ms"
                        field="rtt"
                        digits={1}
                        history={s.history}
                        emptyText={live ? "This browser reports no RTT for the session" : "Waiting for data"}
                    />
                </div>
            </Card>

            <Card
                title="Media stream"
                subtitle={s.video ? `Video track ${s.video.rendition}${s.audio ? ` · audio track ${s.audio.rendition}` : ""}` : "From the broadcast's catalog and the frames it delivers"}
                aside={
                    s.renditions.length > 1 && (
                        <label className="flex items-center gap-2 text-xs text-ink-3">
                            Rendition
                            <select
                                value={s.video?.rendition ?? ""}
                                onChange={onRendition}
                                className="rounded-md border border-line bg-surface-2 px-2 py-1 font-mono text-xs text-ink focus:border-series focus:outline-none"
                            >
                                {s.renditions.map((r) => (
                                    <option key={r.name} value={r.name}>
                                        {r.height ? `${r.height}p` : r.name} · {mbps(r.bitrate)}
                                    </option>
                                ))}
                            </select>
                        </label>
                    )
                }
            >
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
                    <Stat
                        label="Resolution"
                        value={s.video?.width ? `${s.video.width}×${s.video.height}` : DASH}
                        hint={s.video?.bitrate ? `Encoded at ${mbps(s.video.bitrate)}` : undefined}
                    />
                    <Stat
                        label="Frame rate"
                        value={fixed(s.fps, 1)}
                        unit="fps"
                        status={fpsStatus}
                        hint={s.video?.nominalFps ? `Nominal ${s.video.nominalFps.toFixed(2)} fps from timestamps` : undefined}
                    />
                    <Stat
                        label="End-to-end latency"
                        value={fixed(s.latency, 0)}
                        unit="ms"
                        status={latencyStatus}
                        hint={latencyHint}
                    />
                    <Stat
                        label="Codec"
                        value={s.video?.codec ?? DASH}
                        hint={
                            s.audio
                                ? `Audio ${s.audio.codec}, ${(s.audio.sampleRate / 1000).toFixed(1)} kHz, ${s.audio.channels}ch`
                                : undefined
                        }
                    />
                    <Stat
                        label="Container"
                        value={format?.label ?? DASH}
                        status={formatStatus}
                        statusLabel={format ? (format.playable ? "Plays in @moq/watch" : "Not playable in @moq/watch") : "No catalog yet"}
                        hint={format?.spec ?? undefined}
                    />
                </div>
                <div className="mt-3 grid gap-3 lg:grid-cols-2">
                    <LineChart
                        title="End-to-end latency"
                        unit="ms"
                        field="latency"
                        history={s.history}
                        emptyText={ingestSeen ? "Waiting for data" : "Waiting for the ingest clock"}
                        note={
                            clockOffset !== null
                                ? `Excludes decode and render. Host/container clock offset corrected: ${clockOffset >= 0 ? "+" : ""}${clockOffset.toFixed(0)} ms.`
                                : "Excludes decode and render."
                        }
                    />
                    <LineChart title="Received frame rate" unit="fps" field="fps" digits={1} history={s.history} />
                </div>
            </Card>

            <Card title="Container logs" subtitle="stdout and stderr of run-stream.sh and everything it starts">
                <LogStream lines={lines} connected={eventsConnected} onClear={() => setLines([])} />
            </Card>
        </Shell>
    );
}

function Shell({ children }) {
    return <main className="mx-auto flex max-w-[1400px] flex-col gap-5 px-4 py-6 sm:px-6 lg:py-8">{children}</main>;
}
