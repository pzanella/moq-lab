// The dashboard's Relay card, server side. Two small jobs:
//
// 1. Poll moq-relay's internal listener, which run-stream.sh turns on in
//    write_relay_config: /sessions (JSON list of live sessions) and /metrics
//    (Prometheus text). The metrics are counters that only go up, so a live
//    count is `opened - closed` and a rate is the change between two polls.
// 2. Start and stop headless viewers: `moq ... export fmp4` processes that
//    subscribe to the broadcast and throw the media away. They show the relay's
//    fan-out: each one adds egress, while the ingest stays the same.
import { spawn } from "node:child_process";

const POLL_MS = 1000;
// One sample per second, the same window as the browser's charts (HISTORY_SECONDS).
const HISTORY = 120;
// Each viewer is a real MoQ session with its own copy of the media; keep the
// container's CPU and the relay's egress reasonable.
export const MAX_VIEWERS = 50;

// Parses Prometheus text lines like `name{a="1",b="2"} 42` into rows.
export function parseMetrics(text) {
    const rows = [];
    for (const line of text.split("\n")) {
        const m = line.match(/^(\w+)(?:\{(.*)\})?\s+(\S+)$/);
        if (!m) continue; // comments (# HELP, # TYPE) and blank lines
        const labels = Object.fromEntries([...(m[2] ?? "").matchAll(/(\w+)="([^"]*)"/g)].map(([, k, v]) => [k, v]));
        rows.push({ name: m[1], labels, value: Number(m[3]) });
    }
    return rows;
}

// Sums a metric over all its tiers. `role` is the direction of the traffic seen
// from the relay: "publisher" is what it sends out (egress), "subscriber" is what
// it takes in (ingress).
function total(rows, name, role) {
    let sum = 0;
    for (const r of rows) if (r.name === name && (!role || r.labels.role === role)) sum += r.value;
    return sum;
}

export function createRelay({ internal, relayPort, broadcast, jwt, log }) {
    const viewers = new Set();
    let latest = { error: "Waiting for the relay" };
    let history = [];
    let prev = null;

    async function get(path) {
        const res = await fetch(`http://${internal}${path}`, { signal: AbortSignal.timeout(POLL_MS) });
        if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
        return res;
    }

    async function poll() {
        let rows, sessions;
        try {
            rows = parseMetrics(await (await get("/metrics")).text());
            ({ sessions } = await (await get("/sessions")).json());
        } catch (err) {
            latest = { error: `Relay metrics not reachable (${err.message})` };
            prev = null;
            return;
        }
        const now = Date.now();
        const bytesOut = total(rows, "moq_relay_bytes_total", "publisher");
        const bytesIn = total(rows, "moq_relay_bytes_total", "subscriber");
        const mbps = (bytes, prevBytes) =>
            prev ? Math.max(0, ((bytes - prevBytes) * 8) / ((now - prev.t) / 1000) / 1e6) : null;
        latest = {
            // /sessions lists the live sessions, each with the role its client declared
            // when it connected.
            sessions: sessions.length,
            publishers: sessions.filter((s) => s.role === "publisher").length,
            subscribers: sessions.filter((s) => s.role === "subscriber").length,
            // Track subscriptions the relay serves (video, audio, catalog, ...).
            tracks:
                total(rows, "moq_relay_subscriptions_opened_total", "publisher") -
                total(rows, "moq_relay_subscriptions_closed_total", "publisher"),
            egress: mbps(bytesOut, prev?.bytesOut),
            ingress: mbps(bytesIn, prev?.bytesIn),
        };
        prev = { t: now, bytesOut, bytesIn };
        history.push({ t: now, egress: latest.egress, ingress: latest.ingress, subscribers: latest.subscribers });
        if (history.length > HISTORY) history = history.slice(-HISTORY);
    }

    function startViewer() {
        // 127.0.0.1, like the publishers: the viewers are local, so --netem never
        // shapes them. A subscribe-only token is enough with --auth.
        const url = `http://127.0.0.1:${relayPort}/${jwt ? `?jwt=${jwt}` : ""}`;
        const child = spawn("moq", ["--connect", url, "--broadcast", broadcast, "export", "fmp4"], {
            stdio: "ignore",
        });
        viewers.add(child);
        child.on("error", (err) => log(`viewer failed to start: ${err.message}`));
        child.on("exit", (code, signal) => {
            viewers.delete(child);
            if (signal !== "SIGTERM") log(`viewer exited (code ${code}, signal ${signal})`);
        });
    }

    // Starts or stops viewers until `count` are running.
    function setViewers(count) {
        const target = Math.min(MAX_VIEWERS, Math.max(0, Math.floor(Number(count) || 0)));
        while (viewers.size < target) startViewer();
        for (const child of [...viewers].slice(target)) {
            viewers.delete(child);
            child.kill("SIGTERM");
        }
        log(`headless viewers: ${viewers.size}`);
    }

    // The container's --init kills everything on stop anyway; this also covers a
    // dashboard server that exits on its own.
    process.on("exit", () => {
        for (const child of viewers) child.kill("SIGTERM");
    });

    setInterval(poll, POLL_MS);
    poll();

    return {
        setViewers,
        snapshot: () => ({ ...latest, viewers: viewers.size, maxViewers: MAX_VIEWERS, history }),
    };
}
