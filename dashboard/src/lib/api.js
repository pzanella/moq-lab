// Talks to dashboard/server/server.mjs, the container-side half of the dashboard.

export async function fetchConfig() {
    const res = await fetch("/api/config");
    if (!res.ok) throw new Error(`/api/config: HTTP ${res.status}`);
    return res.json();
}

// The active network profile (stream.sh --netem), and a switch to another one.
export async function fetchNetem() {
    const res = await fetch("/api/netem", { cache: "no-store" });
    if (!res.ok) throw new Error(`/api/netem: HTTP ${res.status}`);
    return res.json();
}

export async function setNetem(profile) {
    const res = await fetch("/api/netem", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ profile }),
    });
    if (!res.ok) throw new Error((await res.text()).trim() || `/api/netem: HTTP ${res.status}`);
    return res.json();
}

// The relay's own numbers, and the headless viewers that show its fan-out.
export async function fetchRelay() {
    const res = await fetch("/api/relay", { cache: "no-store" });
    if (!res.ok) throw new Error(`/api/relay: HTTP ${res.status}`);
    return res.json();
}

export async function setViewers(count) {
    const res = await fetch("/api/relay/viewers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ count }),
    });
    if (!res.ok) throw new Error((await res.text()).trim() || `/api/relay/viewers: HTTP ${res.status}`);
    return res.json();
}

// stream.sh --cluster: stop or start an edge relay, to see failover.
export async function setEdge(edge, running) {
    const res = await fetch("/api/relay/edge", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ edge, running }),
    });
    if (!res.ok) throw new Error((await res.text()).trim() || `/api/relay/edge: HTTP ${res.status}`);
    return res.json();
}

// The relay is published on the same host the dashboard was opened from.
// http:// (not https://) is deliberate: @moq/net then fetches the relay's
// self-signed certificate fingerprint from /certificate.sha256 and pins it for
// the WebTransport session, so there's no browser certificate warning to click through.
// `port` picks another relay than config.relayPort: an edge, with --cluster.
export function relayUrlFor(config, port = config.relayPort) {
    const url = new URL(`http://${window.location.hostname}:${port}/`);
    if (config.jwt) url.searchParams.set("jwt", config.jwt);
    return url.toString();
}

// The ingest clock is the container's, the arrival clock is this browser's. On
// macOS those are different machines (the podman VM and the host) and can drift
// apart, so estimate the offset NTP-style and keep the sample with the smallest
// round trip, whose midpoint guess is the tightest.
export async function measureClockOffset(samples = 5) {
    let best = null;
    for (let i = 0; i < samples; i++) {
        const t0 = Date.now();
        const res = await fetch("/api/time", { cache: "no-store" });
        const { now } = await res.json();
        const t1 = Date.now();
        const rtt = t1 - t0;
        if (!best || rtt < best.rtt) best = { rtt, offset: now - (t0 + t1) / 2 };
    }
    return best;
}

export function subscribeEvents({ onLog, onIngest, onStatus }) {
    const source = new EventSource("/api/events");
    source.addEventListener("open", () => onStatus(true));
    source.addEventListener("error", () => onStatus(false));
    source.addEventListener("log", (e) => onLog(JSON.parse(e.data)));
    source.addEventListener("ingest", (e) => onIngest(JSON.parse(e.data)));
    return () => source.close();
}
