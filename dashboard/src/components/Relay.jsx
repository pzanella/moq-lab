import { useEffect, useState } from "react";
import { fetchRelay, setViewers } from "../lib/api.js";
import { DASH, fixed } from "../lib/format.js";
import { Card, Stat } from "./Card.jsx";
import { LineChart } from "./LineChart.jsx";

const POLL_MS = 1000;
const STEP = 10;
const button =
    "rounded-md border border-line bg-surface-2 px-2.5 py-1 text-xs text-ink-2 hover:text-ink disabled:opacity-60";

// The relay seen from the inside: its own counters (moq-relay's /metrics), not
// this browser's. Headless viewers show the fan-out: each one is one more copy of
// the stream going out, while the stream coming in stays the same.
export function Relay() {
    const [relay, setRelay] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);

    useEffect(() => {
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
    }, []);

    const change = async (count) => {
        setBusy(true);
        setError(null);
        try {
            setRelay(await setViewers(count));
        } catch (err) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    };

    const r = relay ?? { history: [] };
    const viewers = r.viewers ?? 0;
    const fanOut = r.egress && r.ingress ? r.egress / r.ingress : null;

    return (
        <Card
            title="Relay"
            subtitle="moq-relay's own counters: every session, not only this browser"
            aside={
                <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-ink-3">
                        {viewers} headless viewer{viewers === 1 ? "" : "s"}
                    </span>
                    <button
                        type="button"
                        className={button}
                        disabled={busy || viewers >= (r.maxViewers ?? 0)}
                        onClick={() => change(viewers + STEP)}
                    >
                        Add {STEP} viewers
                    </button>
                    <button type="button" className={button} disabled={busy || viewers === 0} onClick={() => change(0)}>
                        Remove viewers
                    </button>
                </div>
            }
        >
            {(r.error || error) && <p className="mb-3 font-mono text-xs text-critical">{error ?? r.error}</p>}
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
            <div className="mt-3 grid gap-3 lg:grid-cols-2">
                <LineChart title="Relay egress" unit="Mbps" field="egress" digits={2} history={r.history} />
                <LineChart title="Relay ingress" unit="Mbps" field="ingress" digits={2} history={r.history} />
            </div>
            <p className="mt-3 text-[11px] text-ink-3">
                A headless viewer is a <span className="font-mono">moq export</span> process inside the container that subscribes and drops the media
                (max {r.maxViewers ?? DASH}). Viewers run on loopback, so the network lab does not shape them. The
                relay only pulls a track from the publisher when someone subscribes, and pulls it once for all
                subscribers: so ingress stays flat while egress grows with each viewer.
            </p>
        </Card>
    );
}
