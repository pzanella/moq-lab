import { useEffect, useState } from "react";
import { fetchRelay, setEdge, setViewers } from "../lib/api.js";
import { DASH, fixed } from "../lib/format.js";
import { Card, Stat } from "./Card.jsx";
import { LineChart } from "./LineChart.jsx";
import { StatusBadge } from "./Status.jsx";

const POLL_MS = 1000;
const STEP = 10;
const button =
    "rounded-md border border-line bg-surface-2 px-2.5 py-1 text-xs text-ink-2 hover:text-ink disabled:opacity-60";

// Polls /api/relay once per second. In App, not in the card: with --cluster the
// player also reads it, to move to another edge when its edge stops.
export function useRelay(enabled) {
    const [relay, setRelay] = useState(null);
    useEffect(() => {
        if (!enabled) return;
        let cancelled = false;
        const poll = () =>
            fetchRelay().then(
                (r) => !cancelled && setRelay(r),
                (err) => !cancelled && setRelay({ error: err.message, history: [] }),
            );
        poll();
        const timer = setInterval(poll, POLL_MS);
        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    }, [enabled]);
    return [relay, setRelay];
}

// The relay seen from the inside: its own counters (moq-relay's /metrics), not
// this browser's. Headless viewers show the fan-out: each one is one more copy of
// the stream going out, while the stream coming in stays the same. With
// --cluster it shows each relay of the cluster, and the edges can be stopped.
export function Relay({ relay, onRelay, playerEdge }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);

    const run = async (action) => {
        setBusy(true);
        setError(null);
        try {
            onRelay(await action());
        } catch (err) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    };

    const r = relay ?? { history: [] };
    const viewers = r.viewers ?? 0;
    const fanOut = r.egress && r.ingress ? r.egress / r.ingress : null;
    const cluster = Array.isArray(r.nodes);

    return (
        <Card
            title={cluster ? "Relay cluster" : "Relay"}
            subtitle={
                cluster
                    ? "One origin and two edges, like a CDN: moq-relay's own counters on each"
                    : "moq-relay's own counters: every session, not only this browser"
            }
            aside={
                <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-ink-3">
                        {viewers} headless viewer{viewers === 1 ? "" : "s"}
                    </span>
                    <button
                        type="button"
                        className={button}
                        disabled={busy || viewers >= (r.maxViewers ?? 0)}
                        onClick={() => run(() => setViewers(viewers + STEP))}
                    >
                        Add {STEP} viewers
                    </button>
                    <button
                        type="button"
                        className={button}
                        disabled={busy || viewers === 0}
                        onClick={() => run(() => setViewers(0))}
                    >
                        Remove viewers
                    </button>
                </div>
            }
        >
            {(r.error || error) && <p className="mb-3 font-mono text-xs text-critical">{error ?? r.error}</p>}
            {cluster ? (
                <Cluster
                    nodes={r.nodes}
                    playerEdge={playerEdge}
                    busy={busy}
                    onEdge={(id, running) => run(() => setEdge(id, running))}
                />
            ) : (
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
                    <Stat label="Sessions" value={r.sessions ?? DASH} hint="Connected MoQ sessions" />
                    <Stat
                        label="Subscribers"
                        value={r.subscribers ?? DASH}
                        hint={r.tracks !== undefined ? `${r.tracks} track subscriptions served` : "Subscribe-only sessions"}
                    />
                    <Stat label="Publishers" value={r.publishers ?? DASH} hint="Publish-only sessions" />
                    <Stat
                        label="Egress"
                        value={fixed(r.egress, 2)}
                        unit="Mbps"
                        hint={fanOut ? `${fanOut.toFixed(1)}× the ingress` : "Media sent to subscribers"}
                    />
                    <Stat label="Ingress" value={fixed(r.ingress, 2)} unit="Mbps" hint="Media from publishers" />
                </div>
            )}
            <div className="mt-3 grid gap-3 lg:grid-cols-2">
                {cluster ? (
                    <>
                        <LineChart title="Origin egress (to the edges)" unit="Mbps" field="egress" digits={2} history={r.history} />
                        <LineChart title="Edge egress (both edges, to viewers)" unit="Mbps" field="edgeEgress" digits={2} history={r.history} />
                    </>
                ) : (
                    <>
                        <LineChart title="Relay egress" unit="Mbps" field="egress" digits={2} history={r.history} />
                        <LineChart title="Relay ingress" unit="Mbps" field="ingress" digits={2} history={r.history} />
                    </>
                )}
            </div>
            <p className="mt-3 text-[11px] text-ink-3">
                A headless viewer is a <span className="font-mono">moq export</span> process inside the container that subscribes and drops the media
                (max {r.maxViewers ?? DASH}). Viewers run on loopback, so the network lab does not shape them. The
                relay only pulls a track from the publisher when someone subscribes, and pulls it once for all
                subscribers: so ingress stays flat while egress grows with each viewer.
                {cluster &&
                    " In the cluster the same rule holds on every hop: the origin sends one copy to each edge, whatever the number of viewers, and each edge sends one copy to each of its viewers. Stop an edge to see its viewers, and this page's player, move to the other one."}
            </p>
        </Card>
    );
}

// Topology line and one row per relay. Kept small on purpose: the numbers that
// tell the story are the egress of each relay and its viewers.
function Cluster({ nodes, playerEdge, busy, onEdge }) {
    const [origin, ...edges] = nodes;
    const totalViewers = edges.reduce((sum, e) => sum + (e.up ? (e.subscribers ?? 0) : 0), 0);
    return (
        <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-ink-2">
                <Hop label="publisher" />
                <Arrow />
                <Hop label={`origin :${origin.port}`} detail={`in ${fixed(origin.ingress, 2)} · out ${fixed(origin.egress, 2)} Mbps`} up={origin.up} />
                <Arrow />
                <div className="flex flex-col gap-1">
                    {edges.map((e) => (
                        <Hop
                            key={e.id}
                            label={`edge ${e.id} :${e.port}${playerEdge === e.id ? " ▶" : ""}`}
                            detail={e.up ? `${e.subscribers ?? 0} viewers · out ${fixed(e.egress, 2)} Mbps` : "stopped"}
                            up={e.up}
                        />
                    ))}
                </div>
                <Arrow />
                <Hop label={`${totalViewers} viewers`} />
            </div>
            <div className="overflow-x-auto rounded-lg border border-line">
                <table className="w-full text-left font-mono text-xs tabular-nums">
                    <thead className="bg-surface-2/60 text-[11px] tracking-wider text-ink-3 uppercase">
                        <tr>
                            <th className="px-3 py-2 font-medium">Relay</th>
                            <th className="px-3 py-2 font-medium">State</th>
                            <th className="px-3 py-2 font-medium">Sessions</th>
                            <th className="px-3 py-2 font-medium">Subscribers</th>
                            <th className="px-3 py-2 font-medium">Ingress Mbps</th>
                            <th className="px-3 py-2 font-medium">Egress Mbps</th>
                            <th className="px-3 py-2 font-medium" />
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-line text-ink-2">
                        {nodes.map((n) => (
                            <tr key={n.name}>
                                <td className="px-3 py-2 text-ink">
                                    {n.name} <span className="text-ink-3">:{n.port}</span>
                                    {playerEdge !== undefined && playerEdge === n.id && (
                                        <span className="ml-2 text-ink-3">this player</span>
                                    )}
                                </td>
                                <td className="px-3 py-2">
                                    <StatusBadge status={n.up ? "good" : n.stopped ? "warning" : "critical"}>
                                        {n.up ? "Up" : n.stopped ? "Stopped" : "Down"}
                                    </StatusBadge>
                                </td>
                                <td className="px-3 py-2">{n.up ? n.sessions : DASH}</td>
                                <td className="px-3 py-2">{n.up ? n.subscribers : DASH}</td>
                                <td className="px-3 py-2">{n.up ? fixed(n.ingress, 2) : DASH}</td>
                                <td className="px-3 py-2">{n.up ? fixed(n.egress, 2) : DASH}</td>
                                <td className="px-3 py-2 text-right">
                                    {n.id !== undefined && (
                                        <button
                                            type="button"
                                            className={button}
                                            disabled={busy}
                                            onClick={() => onEdge(n.id, Boolean(n.stopped))}
                                        >
                                            {n.stopped ? `Start edge ${n.id}` : `Stop edge ${n.id}`}
                                        </button>
                                    )}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <p className="text-[11px] text-ink-3">
                The origin's sessions include one cluster link per edge. A cluster link carries both directions, so
                it is not counted as a subscriber. This page opens two sessions on its edge (player and stats), which
                are not counted as subscribers either.
            </p>
        </div>
    );
}

function Hop({ label, detail, up = true }) {
    return (
        <span
            className={`flex flex-col rounded-md border px-2 py-1 ${up ? "border-line bg-surface-2/60" : "border-critical/40 bg-critical/10 text-ink-3"}`}
        >
            <span>{label}</span>
            {detail && <span className="text-[10px] text-ink-3">{detail}</span>}
        </span>
    );
}

function Arrow() {
    return <span className="text-ink-3">→</span>;
}
