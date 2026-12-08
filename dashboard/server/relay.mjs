// The dashboard's Relay card, server side. Three small jobs:
//
// 1. Poll moq-relay's internal listener, which run-stream.sh turns on in
//    write_relay_config: /sessions (JSON list of live sessions) and /metrics
//    (Prometheus text). The metrics are counters that only go up, so a live
//    count is `opened - closed` and a rate is the change between two polls.
//    With stream.sh --cluster there are three relays (origin, edge 1, edge 2),
//    each with its own internal listener, and each is polled the same way.
// 2. Start and stop headless viewers: `moq ... export fmp4` processes that
//    subscribe to the broadcast and throw the media away. They show the relay's
//    fan-out: each one adds egress, while the ingest stays the same. With
//    --cluster they connect to the edges, and move to the other edge when theirs
//    stops.
// 3. With --cluster, stop and start an edge relay, to show failover.
import { spawn } from "node:child_process";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";

const POLL_MS = 1000;
// One sample per second, the same window as the browser's charts (HISTORY_SECONDS).
const HISTORY = 120;
// Each viewer is a real MoQ session with its own copy of the media; keep the
// container's CPU and the relay's egress reasonable.
export const MAX_VIEWERS = 50;
// A viewer whose edge went away tries again after this long, on another edge.
const RESPAWN_MS = 1000;
// run-stream.sh's run_edge loop reads these files: <prefix>N.stopped keeps edge N
// down, <prefix>N.pid is the PID of its running moq-relay. Keep the names in sync.
const EDGE_CONTROL = "/tmp/moq-lab-edge";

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

// Parses run-stream.sh's --cluster-edges value, "4444=127.0.0.1:9102,4445=127.0.0.1:9103":
// the edge's relay port, and its internal listener. Edges are numbered from 1.
export function parseEdges(spec) {
    if (!spec) return [];
    return spec.split(",").map((item, i) => {
        const [port, internal] = item.split("=");
        if (!/^\d+$/.test(port ?? "") || !internal) throw new Error(`--cluster-edges: bad entry "${item}"`);
        return { id: i + 1, port: Number(port), internal };
    });
}

// Picks the edge for a viewer: of the edges that are up, the one with the fewest
// viewers (the first one on a tie), and not `avoid` (the edge a viewer just lost)
// when another one is up. null when no edge is up.
export function pickEdge(edges, counts, avoid = null) {
    const up = edges.filter((e) => e.up);
    const choices = up.some((e) => e.id !== avoid) ? up.filter((e) => e.id !== avoid) : up;
    let best = null;
    for (const e of choices) if (!best || (counts.get(e.id) ?? 0) < (counts.get(best.id) ?? 0)) best = e;
    return best?.id ?? null;
}

// Sums a metric over all its tiers. `role` is the direction of the traffic seen
// from the relay: "publisher" is what it sends out (egress), "subscriber" is what
// it takes in (ingress).
function total(rows, name, role) {
    let sum = 0;
    for (const r of rows) if (r.name === name && (!role || r.labels.role === role)) sum += r.value;
    return sum;
}

// One relay's internal listener, polled once per second. `latest` holds the
// numbers the card shows; `prev` the counters of the poll before, for rates.
function createNode(internal) {
    /** @type {{ latest: Record<string, any>, up: boolean, prev: any, poll?: () => Promise<void> }} */
    const node = { latest: { error: "Waiting for the relay" }, up: false, prev: null };

    async function get(path) {
        const res = await fetch(`http://${internal}${path}`, { signal: AbortSignal.timeout(POLL_MS) });
        if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
        return res;
    }

    node.poll = async () => {
        let rows, sessions;
        try {
            rows = parseMetrics(await (await get("/metrics")).text());
            ({ sessions } = await (await get("/sessions")).json());
        } catch (err) {
            node.latest = { error: `Relay metrics not reachable (${err.message})` };
            node.up = false;
            node.prev = null;
            return;
        }
        const { prev } = node;
        const now = Date.now();
        const bytesOut = total(rows, "moq_relay_bytes_total", "publisher");
        const bytesIn = total(rows, "moq_relay_bytes_total", "subscriber");
        const mbps = (bytes, prevBytes) =>
            prev ? Math.max(0, ((bytes - prevBytes) * 8) / ((now - prev.t) / 1000) / 1e6) : null;
        node.latest = {
            // /sessions lists the live sessions, each with the role its client declared
            // when it connected. A cluster link declares no role (it carries both
            // directions), so it counts as a session only.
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
        node.up = true;
        node.prev = { t: now, bytesOut, bytesIn };
    };
    return node;
}

export function createRelay({ internal, relayPort, broadcast, jwt, log, edges = [] }) {
    // Each entry is one headless viewer: { child, edge, timer }. `child` is null
    // while it waits to try again on another edge.
    const viewers = new Set();
    const origin = createNode(internal);
    const edgeNodes = edges.map((e) => ({ ...e, node: createNode(e.internal) }));
    let history = [];

    const isStopped = (id) => {
        try {
            readFileSync(`${EDGE_CONTROL}${id}.stopped`);
            return true;
        } catch {
            return false;
        }
    };
    // An edge counts as up when its metrics answer and nobody asked it to stop
    // (it can take a moment to go away after "Stop edge").
    const edgeStates = () => edgeNodes.map((e) => ({ id: e.id, up: e.node.up && !isStopped(e.id) }));

    async function poll() {
        await Promise.all([origin.poll(), ...edgeNodes.map((e) => e.node.poll())]);
        const o = origin.latest;
        const entry = { t: Date.now(), egress: o.egress, ingress: o.ingress, subscribers: o.subscribers };
        if (edgeNodes.length) {
            // What the edges send to their viewers, together. With the origin's own
            // egress next to it, it shows the CDN at work: the origin sends one copy
            // per edge, the edges send one copy per viewer.
            const out = edgeNodes.map((e) => e.node.latest.egress).filter((v) => typeof v === "number");
            entry.edgeEgress = out.length ? out.reduce((a, b) => a + b, 0) : null;
        }
        history.push(entry);
        if (history.length > HISTORY) history = history.slice(-HISTORY);
    }

    function viewerCounts() {
        const counts = new Map();
        for (const v of viewers) if (v.edge !== null) counts.set(v.edge, (counts.get(v.edge) ?? 0) + 1);
        return counts;
    }

    // Starts (or restarts) one viewer. Without --cluster it connects to the relay;
    // with it, to the edge pickEdge() chooses.
    function spawnViewer(v, avoid = null) {
        if (!viewers.has(v)) return; // removed while it waited to try again
        let port = relayPort;
        if (edgeNodes.length) {
            // Count the others only: `v` itself may still hold the edge it lost.
            v.edge = null;
            v.edge = pickEdge(edgeStates(), viewerCounts(), avoid);
            if (v.edge === null) {
                // No edge is up: try again later.
                v.timer = setTimeout(() => spawnViewer(v), RESPAWN_MS);
                return;
            }
            port = edgeNodes.find((e) => e.id === v.edge).port;
        }
        // 127.0.0.1, like the publishers: the viewers are local, so --netem never
        // shapes them. A subscribe-only token is enough with --auth.
        const url = `http://127.0.0.1:${port}/${jwt ? `?jwt=${jwt}` : ""}`;
        const child = spawn("moq", ["--connect", url, "--broadcast", broadcast, "export", "fmp4"], {
            stdio: "ignore",
        });
        v.child = child;
        child.on("error", (err) => log(`viewer failed to start: ${err.message}`));
        child.on("exit", (code, signal) => {
            if (v.child !== child) return;
            v.child = null;
            // Stopped by setViewers(). Checked by membership, not by signal: moq can
            // catch SIGTERM and exit with a plain exit code.
            if (!viewers.has(v)) return;
            if (!edgeNodes.length) {
                viewers.delete(v);
                log(`viewer exited (code ${code}, signal ${signal})`);
                return;
            }
            // Its edge went away (a stopped edge closes its sessions): move to
            // another edge, as a CDN client would.
            const lost = v.edge;
            v.timer = setTimeout(() => spawnViewer(v, lost), RESPAWN_MS);
        });
    }

    function stopViewer(v) {
        viewers.delete(v);
        clearTimeout(v.timer);
        v.child?.kill("SIGTERM");
    }

    // Starts or stops viewers until `count` are running.
    function setViewers(count) {
        const target = Math.min(MAX_VIEWERS, Math.max(0, Math.floor(Number(count) || 0)));
        while (viewers.size < target) {
            const v = { child: null, edge: null, timer: null };
            viewers.add(v);
            spawnViewer(v);
        }
        for (const v of [...viewers].slice(target)) stopViewer(v);
        log(`headless viewers: ${viewers.size}`);
    }

    // Stops or starts edge `id`. run-stream.sh's run_edge loop does the rest: it
    // keeps the edge down while the .stopped file exists, and starts it again once
    // the file is gone.
    function setEdge(id, running) {
        const edge = edgeNodes.find((e) => e.id === Number(id));
        if (!edge) throw new Error(`no edge ${id}`);
        const flag = `${EDGE_CONTROL}${edge.id}.stopped`;
        if (running) {
            try {
                unlinkSync(flag);
            } catch {
                // already running
            }
            log(`edge ${edge.id}: starting`);
            return;
        }
        writeFileSync(flag, "");
        edge.node.up = false;
        try {
            // SIGTERM: the relay sends its sessions a GOAWAY and exits once they left.
            process.kill(Number(readFileSync(`${EDGE_CONTROL}${edge.id}.pid`, "utf8")), "SIGTERM");
        } catch (err) {
            log(`edge ${edge.id}: could not stop it (${err.message})`);
        }
        log(`edge ${edge.id}: stopped`);
    }

    // The container's --init kills everything on stop anyway; this also covers a
    // dashboard server that exits on its own.
    process.on("exit", () => {
        for (const v of viewers) v.child?.kill("SIGTERM");
    });

    setInterval(poll, POLL_MS);
    poll();

    function snapshot() {
        /** @type {Record<string, any>} */
        const snap = { ...origin.latest, viewers: viewers.size, maxViewers: MAX_VIEWERS, history };
        if (edgeNodes.length) {
            const counts = viewerCounts();
            const states = edgeStates();
            snap.nodes = [
                { name: "origin", port: relayPort, up: origin.up, ...origin.latest },
                ...edgeNodes.map((e, i) => ({
                    name: `edge ${e.id}`,
                    id: e.id,
                    port: e.port,
                    up: states[i].up,
                    stopped: isStopped(e.id),
                    viewers: counts.get(e.id) ?? 0,
                    ...e.node.latest,
                })),
            ];
        }
        return snap;
    }

    return { setViewers, setEdge: edgeNodes.length ? setEdge : null, snapshot };
}
