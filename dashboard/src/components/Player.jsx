import "@moq/watch/element";
import { useCallback, useEffect, useRef, useState } from "react";
import { behindLive, delayAttribute, rewindUrl } from "../lib/dvr.js";
import { clockTimeMillis, DASH } from "../lib/format.js";
import {
    AdTracker,
    EventTimeline,
    readCreativeRecord,
    SEGMENTATION_TYPE,
    SEGMENTATION_TYPE_NAMES,
    upidBroadcast,
} from "../lib/sgai.js";
import { transportLabel } from "../lib/transport.js";
import { Card } from "./Card.jsx";
import { Rewind } from "./Rewind.jsx";
import { StatusBadge } from "./Status.jsx";

const MAX_RECORDS = 12;
const MAX_SWITCHES = 20;
const MAX_BEACONS = 14;
// Creative records are kept by their m for the last few breaks only.
const MAX_CREATIVES = 4;

const BEACON_STATUS = { pending: "text-ink-3", sent: "text-good", failed: "text-critical" };

// Pseudonymous id for this page, added to every tracking request (draft-riedl
// section 7.1), so the beacon sink can count one hit per viewer. Never a device id.
function newClientId() {
    return globalThis.crypto?.randomUUID?.().slice(0, 8) ?? Math.random().toString(36).slice(2, 10);
}

const TIMELINE_STATE = {
    connecting: { status: "warning", label: "Connecting" },
    waiting: { status: "warning", label: "Waiting for events" },
    live: { status: "good", label: "Events live" },
    reconnecting: { status: "critical", label: "Reconnecting" },
};

// Plays the stream with @moq/watch. With --sgai-mode it also acts on the Event
// Timeline, as the SGAI-over-MOQ spec's subscriber does: Ad Start names the ad
// broadcast, Placement Opportunity Start switches to it, Placement Opportunity End
// switches back to the content, and a Program Blackout Override covers the content.
// The creative record of each break (draft-riedl-moq-ad-creative-signaling-00, on
// the "creatives" track) gives the tracking URLs, fired while the ad plays.
export function Player({ config, relayUrl, video }) {
    // `seq` gives every switch its own <moq-watch> (see Watch below).
    const [view, setView] = useState({ kind: "content", broadcast: config.broadcast, seq: 0 });
    const [muted, setMuted] = useState(true);
    const [blackout, setBlackout] = useState(null);
    const [timelineState, setTimelineState] = useState(null);
    const [records, setRecords] = useState([]);
    const [switches, setSwitches] = useState([]);
    const [transport, setTransport] = useState(null);
    const [beacons, setBeacons] = useState([]);
    // stream.sh --dvr: how far behind live the player should play (0 = live edge),
    // and how far behind it really is.
    const [dvr, setDvr] = useState({ behind: 0, changes: 0 });
    const behind = dvr.behind;
    const onBehind = useCallback((value) => setDvr((prev) => ({ behind: value, changes: prev.changes + 1 })), []);
    const [measured, setMeasured] = useState(null);
    const adBroadcast = useRef(null);
    const switchedAt = useRef(null);
    const creatives = useRef(new Map());
    const tracker = useRef(null);
    const clientId = useRef(null);
    clientId.current ??= newClientId();

    // A beacon is reported twice: when it goes out, and with its result.
    const onBeacon = useCallback((beacon) => {
        setBeacons((prev) => {
            const i = prev.findIndex((b) => b.id === beacon.id);
            if (i === -1) return [beacon, ...prev].slice(0, MAX_BEACONS);
            const next = [...prev];
            next[i] = beacon;
            return next;
        });
    }, []);

    const switchTo = useCallback((kind, broadcast) => {
        switchedAt.current = performance.now();
        setView((prev) => ({ kind, broadcast, seq: prev.seq + 1 }));
    }, []);

    // Switch time: from the moment the player acted on the record to the first frame
    // drawn from the new broadcast.
    const onFirstFrame = useCallback((kind) => {
        // The first ad frame drawn is the impression moment.
        if (kind === "ad") tracker.current?.start();
        if (switchedAt.current === null) return;
        const ms = performance.now() - switchedAt.current;
        switchedAt.current = null;
        setSwitches((prev) => [...prev, { kind, ms }].slice(-MAX_SWITCHES));
    }, []);

    useEffect(() => {
        if (!config.eventsBroadcast) return;
        const timeline = new EventTimeline({
            relayUrl,
            broadcast: config.eventsBroadcast,
            onState: setTimelineState,
            onCreative: (record) => {
                const creative = readCreativeRecord(record);
                if (!creative || record.m === undefined) {
                    console.warn("[dashboard] creative record ignored:", record);
                    return;
                }
                creatives.current.set(record.m, creative);
                for (const key of [...creatives.current.keys()].slice(0, -MAX_CREATIVES)) creatives.current.delete(key);
            },
            onRecord: (record) => {
                const { data } = record;
                setRecords((prev) => [{ ...record, at: Date.now() }, ...prev].slice(0, MAX_RECORDS));
                switch (data.segmentation_type_id) {
                    case SEGMENTATION_TYPE.AD_START: {
                        adBroadcast.current = upidBroadcast(data.segmentation_upid_uri);
                        // The creative record of this break carries the same m (draft-riedl
                        // section 5.2) and arrived earlier (section 5.3).
                        tracker.current?.stop();
                        const creative = creatives.current.get(record.m);
                        tracker.current = creative ? new AdTracker(creative, { clientId: clientId.current, onBeacon }) : null;
                        break;
                    }
                    case SEGMENTATION_TYPE.PLACEMENT_OPPORTUNITY_START:
                        if (adBroadcast.current) switchTo("ad", adBroadcast.current);
                        break;
                    case SEGMENTATION_TYPE.PLACEMENT_OPPORTUNITY_END:
                        tracker.current?.stop();
                        tracker.current = null;
                        adBroadcast.current = null;
                        switchTo("content", config.broadcast);
                        break;
                    case SEGMENTATION_TYPE.PROGRAM_BLACKOUT_OVERRIDE:
                        setBlackout(data.no_regional_blackout_flag === false ? (data.segmentation_upid_uri ?? "") : null);
                        break;
                    default:
                        break;
                }
            },
        });
        return () => {
            timeline.close();
            tracker.current?.stop();
            tracker.current = null;
        };
    }, [config, relayUrl, switchTo, onBeacon]);

    const timeline = timelineState && (TIMELINE_STATE[timelineState] ?? TIMELINE_STATE.connecting);
    const lastToAd = [...switches].reverse().find((s) => s.kind === "ad");
    const lastToContent = [...switches].reverse().find((s) => s.kind === "content");

    return (
        <Card
            title="Player"
            subtitle={`Playing ${view.broadcast} with @moq/watch`}
            aside={
                <div className="flex flex-wrap items-center gap-2">
                    {config.eventsBroadcast && (
                        <StatusBadge status={view.kind === "ad" ? "warning" : "good"}>
                            {view.kind === "ad" ? "Ad break" : "Content"}
                        </StatusBadge>
                    )}
                    {timeline && <StatusBadge status={timeline.status}>{timeline.label}</StatusBadge>}
                    {/* The player has its own session, apart from the dashboard's monitor:
                        each one races WebTransport and WebSocket by itself. */}
                    <StatusBadge status={transport ? (transport === "websocket" ? "warning" : "good") : "idle"}>
                        {transportLabel(transport) ?? "Not connected"}
                    </StatusBadge>
                    <button
                        type="button"
                        onClick={() => setMuted((m) => !m)}
                        className="rounded-md border border-line bg-surface-2 px-2.5 py-1 text-xs text-ink-2 hover:text-ink"
                    >
                        {muted ? "Unmute" : "Mute"}
                    </button>
                </div>
            }
        >
            <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                <div className="relative overflow-hidden rounded-lg border border-line bg-black">
                    {/* A new relay URL (another edge, with --cluster) also gets a fresh
                        element, so the old session closes cleanly. So does a rewind: a
                        new subscription with the longer max age makes the relay send the
                        past groups again, which a running one would not. rewindUrl() gives
                        it its own session (see lib/dvr.js). */}
                    <Watch
                        key={`${view.seq}-${relayUrl}-${dvr.changes}`}
                        url={rewindUrl(relayUrl, dvr.changes)}
                        name={view.broadcast}
                        muted={muted}
                        paused={blackout !== null}
                        delay={delayAttribute(behind)}
                        onBehind={config.dvr ? setMeasured : undefined}
                        onFirstFrame={() => onFirstFrame(view.kind)}
                        onTransport={setTransport}
                    />
                    {blackout !== null && (
                        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/90 p-4 text-center">
                            <span className="text-sm font-semibold text-ink">Regional blackout</span>
                            <span className="font-mono text-xs break-all text-ink-3">
                                Alternate content: {blackout || "none given"}
                            </span>
                        </div>
                    )}
                </div>

                {config.eventsBroadcast ? (
                    <div className="flex min-w-0 flex-col gap-3">
                        <div className="grid grid-cols-2 gap-3">
                            <SwitchStat label="Switch to ad" value={lastToAd?.ms} />
                            <SwitchStat label="Back to content" value={lastToContent?.ms} />
                        </div>
                        <p className="text-[11px] text-ink-3">
                            From the event to the first frame drawn from the new broadcast. Includes the new
                            subscription, the first keyframe, and decoding.
                        </p>
                        <ol className="flex flex-col divide-y divide-line rounded-lg border border-line bg-surface-2/60 font-mono text-xs">
                            {records.length === 0 && <li className="px-3 py-2 text-ink-3">No events yet</li>}
                            {records.map((r) => (
                                <li key={`${r.at}-${r.data.segmentation_event_id}-${r.data.segmentation_type_id}-${r.m}`} className="flex justify-between gap-3 px-3 py-2">
                                    <span className="truncate text-ink-2">
                                        {SEGMENTATION_TYPE_NAMES[r.data.segmentation_type_id] ?? r.data.segmentation_type_id}
                                    </span>
                                    <span className="shrink-0 text-ink-3">
                                        id {r.data.segmentation_event_id} · m {r.m}
                                    </span>
                                </li>
                            ))}
                        </ol>
                        <AdTracking beacons={beacons} />
                    </div>
                ) : config.dvr ? (
                    <Rewind dvr={config.dvr} behind={behind} onBehind={onBehind} measured={measured} video={video} />
                ) : (
                    <p className="text-xs text-ink-3">
                        Start the stream with --sgai-mode to see the player switch between the content and ad
                        broadcasts here, or with --dvr to watch behind live.
                    </p>
                )}
            </div>
        </Card>
    );
}

// One <moq-watch> per broadcast. A switch mounts a new one and unmounts the old one,
// which closes its subscription: the UNSUBSCRIBE/RESUBSCRIBE of the SGAI spec. Changing
// `name` on one element instead reuses its video pipeline, and the first frames of the
// new broadcast then fail to decode (content and ad share the track name 0.m4s).
// `onFrame` (optional) gets every frame drawn, for the webcam card's latency.
// `delay` (optional, stream.sh --dvr) is the `delay` attribute from lib/dvr.js:
// null for the live edge. `onBehind` (optional) gets how far behind live the
// picture is, in seconds, twice a second.
export function Watch({ url, name, muted, paused, delay = null, onFirstFrame, onFrame, onTransport, onBehind }) {
    const ref = useRef(null);
    const onBehindRef = useRef(onBehind);
    onBehindRef.current = onBehind;
    const onFirstFrameRef = useRef(onFirstFrame);
    onFirstFrameRef.current = onFirstFrame;
    const onFrameRef = useRef(onFrame);
    onFrameRef.current = onFrame;
    const onTransportRef = useRef(onTransport);
    onTransportRef.current = onTransport;

    useEffect(() => {
        const el = ref.current;
        // Before url and name: the first subscription already takes its max age
        // from the delay.
        if (delay === null) el.removeAttribute("delay");
        else el.setAttribute("delay", delay);
        el.setAttribute("url", url);
        el.setAttribute("name", name);
        el.toggleAttribute("muted", muted);
        el.toggleAttribute("paused", paused);
    }, [url, name, muted, paused, delay]);

    // The newest frame received is the live edge; the frame on screen is what
    // the viewer sees. Both are media timestamps in ms.
    useEffect(() => {
        const el = ref.current;
        const timer = setInterval(() => {
            if (!onBehindRef.current) return;
            onBehindRef.current(behindLive(el.sync.out.timestamp.peek(), el.renderer.out.timestamp.peek()));
        }, 500);
        return () => clearInterval(timer);
    }, []);

    useEffect(() => {
        let done = false;
        const stop = ref.current.renderer.out.frame.subscribe((frame) => {
            if (!frame) return;
            onFrameRef.current?.(frame);
            if (done) return;
            done = true;
            onFirstFrameRef.current?.();
        });
        return stop;
    }, []);

    // "webtransport" or "websocket" while connected, undefined in between. It can
    // change on a reconnect, for example when UDP gets blocked.
    useEffect(() => {
        const transport = ref.current.connection.transport;
        onTransportRef.current?.(transport.peek() ?? null);
        return transport.subscribe((value) => onTransportRef.current?.(value ?? null));
    }, []);

    return (
        <moq-watch ref={ref}>
            <canvas className="block aspect-video w-full" />
        </moq-watch>
    );
}

// The tracking requests fired for the ads, newest first. "+12.3 s" is the time played
// since the first ad frame when the request went out.
function AdTracking({ beacons }) {
    return (
        <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-medium tracking-wider text-ink-3 uppercase">Ad tracking</span>
            <ol className="flex flex-col divide-y divide-line rounded-lg border border-line bg-surface-2/60 font-mono text-xs">
                {beacons.length === 0 && <li className="px-3 py-2 text-ink-3">No beacons yet</li>}
                {beacons.map((b) => (
                    <li key={b.id} className="flex justify-between gap-3 px-3 py-2" title={b.url}>
                        <span className="truncate text-ink-2">
                            {b.event} <span className="text-ink-3">· {b.creative}</span>
                        </span>
                        <span className="shrink-0 text-ink-3 tabular-nums">
                            {clockTimeMillis(b.at)} · +{(b.elapsedMs / 1000).toFixed(1)} s ·{" "}
                            <span className={BEACON_STATUS[b.status]}>{b.status}</span>
                        </span>
                    </li>
                ))}
            </ol>
        </div>
    );
}

function SwitchStat({ label, value }) {
    return (
        <div className="flex flex-col gap-1 rounded-lg border border-line bg-surface-2/60 p-3">
            <span className="text-[11px] font-medium tracking-wider text-ink-3 uppercase">{label}</span>
            <span className="font-mono text-xl text-ink tabular-nums">
                {value === undefined ? DASH : Math.round(value)}
                {value !== undefined && <span className="ml-1 text-xs text-ink-3">ms</span>}
            </span>
        </div>
    );
}
