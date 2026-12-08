#!/usr/bin/env node
// Dashboard backend: serves the built web UI (dashboard/dist) and the small
// API it reads alongside its own MoQ subscription. Runs inside the Podman
// container next to the relay, started by run-stream.sh when stream.sh gets
// --dashboard. Plain Node, no dependencies -- same as ssai/ and csai/.
//
//   GET /api/config   what the browser needs to subscribe (relay port, broadcast, mode, viewer JWT,
//                     live ingest ports)
//   GET /api/time     this container's clock, so the browser can correct for host/VM clock skew
//   GET /api/events   Server-Sent Events: `log` (container stdout/stderr lines) and
//                     `ingest` (lib/ingest-clock.mjs samples, for end-to-end latency)
//   GET /api/netem    the active network profile (stream.sh --netem)
//   POST /api/netem   switch to another profile: {"profile": "<name>"}
//   GET /api/relay    the relay's own numbers (sessions, viewers, egress/ingress Mbps,
//                     history), from its internal /metrics listener (relay.mjs)
//   POST /api/relay/viewers  start or stop headless viewers until N run: {"count": N}
//   POST /api/relay/edge     stream.sh --cluster: stop or start an edge relay: {"edge": 1, "running": false}
//   GET /hls/...      the stream as HLS, forwarded to `moq export hls` (stream.sh --compare-hls)
//   GET /beacon/<event>?pod=..&creative=..&cid=..
//                     SGAI ad tracking sink: the tracking URLs in the creative records
//                     point here. Logs each hit to the log stream, answers 204.
//   GET /api/fetch/<track>?group=N  one group of a track of the broadcast, forwarded to the
//                     relay's HTTP /fetch (a MoQ FETCH), for the player's "Fetch a past group"
//
// Usage: node server.mjs --port 8080 --relay-port 4443 --broadcast bbb.hang --mode base
//                        --abr-ladder false --log-file /tmp/moq-lab.log --ingest-file /tmp/moq-lab-ingest.json
//                        --relay-internal 127.0.0.1:9101
//                        [--cluster-edges 4444=127.0.0.1:9102,4445=127.0.0.1:9103]
//                        [--hls-port 4441] [--dvr 60]
import { createReadStream, existsSync, openSync, readFileSync, readSync, statSync, closeSync } from "node:fs";
import { createServer, request } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "../../lib/cli.mjs";
import { createLogger } from "../../lib/log.mjs";
import { applyProfile, currentShaping, PROFILES } from "../../lib/netem.mjs";
import { createRelay, parseEdges } from "./relay.mjs";

const log = createLogger("dashboard");

const args = parseArgs(process.argv.slice(2));
const PORT = Number(args.port ?? 8080);
const LOG_FILE = args["log-file"];
const INGEST_FILE = args["ingest-file"];
const HLS_PORT = args["hls-port"] ? Number(args["hls-port"]) : null;
const DIST = fileURLToPath(new URL(args.dist ?? "../dist/", import.meta.url));
// stream.sh --cluster: the edge relays, each with its relay port and internal listener.
const EDGES = parseEdges(args["cluster-edges"]);

const CONFIG = {
    broadcast: args.broadcast,
    relayPort: Number(args["relay-port"] ?? 4443),
    mode: args.mode ?? "base",
    abrLadder: args["abr-ladder"] === "true",
    // SGAI's Event Timeline broadcast. stream.sh names it <name>-events, where the
    // content broadcast is <name>.hang or <name>.multi.hang.
    eventsBroadcast: args.mode === "sgai" ? `${args.broadcast.replace(/(\.multi)?\.hang$/, "")}-events` : null,
    // Subscribe-only token from stream.sh --auth/--auth-key. Handing it to anyone who
    // can reach the dashboard is fine for this sandbox: they could already reach the
    // terminal it was printed in.
    jwt: process.env.MOQ_LAB_VIEWER_JWT || null,
    // Network profiles can only be switched when stream.sh --netem gave the
    // container NET_ADMIN, so the dashboard only offers them then.
    netem: process.env.MOQ_LAB_NETEM
        ? Object.fromEntries(Object.entries(PROFILES).map(([name, p]) => [name, p.label]))
        : null,
    // The HLS playlist for the "MoQ vs HLS" view, on this same origin.
    hls: HLS_PORT ? `/hls/${args.broadcast}/master.m3u8` : null,
    // With --cluster the browser plays from an edge, not from the origin at relayPort.
    cluster: EDGES.length ? { edges: EDGES.map(({ id, port }) => ({ id, port })) } : null,
    // stream.sh --live: the host ports of the RTMP and SRT listeners, so the page
    // can show the URLs to push to.
    // stream.sh --dvr: how many seconds of past groups the relay keeps. 0 when off:
    // the relay then keeps its default 30s, and the player stays at the live edge.
    dvr: Number(args.dvr ?? 0) || 0,
    live:
        args.mode === "live"
            ? { rtmpPort: Number(process.env.MOQ_LAB_RTMP_PORT || 1935), srtPort: Number(process.env.MOQ_LAB_SRT_PORT || 9000) }
            : null,
};

const relay = args["relay-internal"]
    ? createRelay({
          internal: args["relay-internal"],
          relayPort: CONFIG.relayPort,
          broadcast: CONFIG.broadcast,
          jwt: CONFIG.jwt,
          log,
          edges: EDGES,
      })
    : null;

let netemProfile = process.env.MOQ_LAB_NETEM || null;
// A profile name is a few bytes; refuse anything bigger before parsing it.
const MAX_BODY_BYTES = 1024;

// How much log history a newly opened tab gets.
const LOG_BACKLOG = 1000;

const clients = new Set();
const backlog = [];
let logSeq = 0;
let latestIngest = null;

function broadcastEvent(event, data) {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(frame);
}

// Rust binaries usually drop colors when not on a TTY, but a tee'd stream can
// still carry some -- the browser renders plain text.
// biome-ignore lint/suspicious/noControlCharactersInRegex: \x1b (ESC) starts every ANSI escape code.
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

function pushLogLine(text) {
    const entry = { seq: logSeq++, t: Date.now(), text: text.replace(ANSI, "") };
    backlog.push(entry);
    if (backlog.length > LOG_BACKLOG) backlog.shift();
    broadcastEvent("log", entry);
}

// Tails run-stream.sh's tee'd output. Polling rather than fs.watch: inotify
// events are unreliable on the overlay/bind filesystems a container may sit on,
// and a 250ms delay is invisible in a log view.
function tailLogFile(file) {
    let offset = 0;
    let partial = "";
    const buf = Buffer.alloc(64 * 1024);
    setInterval(() => {
        let size;
        try {
            size = statSync(file).size;
        } catch {
            return; // not created yet
        }
        if (size < offset) offset = 0; // truncated
        if (size === offset) return;
        const fd = openSync(file, "r");
        try {
            while (offset < size) {
                const n = readSync(fd, buf, 0, Math.min(buf.length, size - offset), offset);
                if (n <= 0) break;
                offset += n;
                const lines = (partial + buf.toString("utf8", 0, n)).split(/\r?\n/);
                partial = lines.pop();
                for (const line of lines) if (line.trim()) pushLogLine(line);
            }
        } finally {
            closeSync(fd);
        }
    }, 250);
}

function watchIngestFile(file) {
    let lastRaw = "";
    setInterval(() => {
        let raw;
        try {
            raw = readFileSync(file, "utf8");
        } catch {
            return;
        }
        if (raw === lastRaw) return;
        lastRaw = raw;
        try {
            latestIngest = JSON.parse(raw);
            broadcastEvent("ingest", latestIngest);
        } catch {
            // lib/ingest-clock.mjs writes atomically; a parse error means a foreign file.
        }
    }, 250);
}

const CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".json": "application/json",
    ".woff2": "font/woff2",
    ".ico": "image/x-icon",
};

// Ad tracking beacons (SGAI, draft-riedl-moq-ad-creative-signaling-00). This stands
// in for the distributor's "beacon proxy" of the draft's section 7: it would forward
// each hit to the measurement vendors, here it only logs it. Like the draft's
// section 7.1, it counts one hit per (event, pod, creative, client id), so a
// repeated request is logged as a duplicate. The set is cleared when it gets big:
// this is a sandbox, a rare double count after that is fine.
const BEACON_EVENT = /^\/beacon\/([A-Za-z]{1,32})$/;
const MAX_BEACON_KEYS = 10000;
const beaconsSeen = new Set();

function handleBeacon(req, res, url) {
    const event = url.pathname.match(BEACON_EVENT)?.[1];
    if (!event) {
        res.writeHead(404).end();
        return;
    }
    // Only short, plain values reach the log line.
    const param = (name) => (url.searchParams.get(name) ?? "").replace(/[^\w.:-]/g, "").slice(0, 64) || "-";
    const key = `${event}|${param("pod")}|${param("creative")}|${param("cid")}`;
    const duplicate = beaconsSeen.has(key);
    if (!duplicate) {
        if (beaconsSeen.size >= MAX_BEACON_KEYS) beaconsSeen.clear();
        beaconsSeen.add(key);
    }
    log(`beacon ${event} pod=${param("pod")} creative=${param("creative")} cid=${param("cid")}${duplicate ? " (duplicate)" : ""}`);
    // A player on another origin (127.0.0.1 instead of localhost) can still send it.
    res.writeHead(204, { "access-control-allow-origin": "*", "cache-control": "no-store" });
    res.end();
}

function sendJson(res, body) {
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
}

async function sendNetem(res) {
    sendJson(res, { profile: netemProfile, shaping: await currentShaping() });
}

function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        let body = "";
        req.setEncoding("utf8");
        req.on("data", (chunk) => {
            body += chunk;
            if (body.length > MAX_BODY_BYTES) {
                reject(new Error("body too large"));
                req.destroy();
            }
        });
        req.on("end", () => {
            try {
                resolve(JSON.parse(body));
            } catch {
                reject(new Error("body is not JSON"));
            }
        });
        req.on("error", reject);
    });
}

async function handleNetem(req, res) {
    if (!CONFIG.netem) {
        res.writeHead(404).end();
        return;
    }
    if (req.method !== "GET" && req.method !== "POST") {
        res.writeHead(405).end();
        return;
    }
    if (req.method === "POST") {
        // A cross-site page can't send this content type without a CORS preflight,
        // which this server never answers, so only the dashboard itself can switch.
        if (req.headers["content-type"] !== "application/json") throw new Error("expected application/json");
        const { profile } = await readJsonBody(req);
        // applyProfile() only accepts a name from PROFILES; it never builds a command
        // from the request.
        await applyProfile(profile);
        netemProfile = profile;
        log(`network profile: ${profile}`);
    }
    await sendNetem(res);
}

async function handleViewers(req, res) {
    if (!relay) {
        res.writeHead(404).end();
        return;
    }
    if (req.method !== "POST") {
        res.writeHead(405).end();
        return;
    }
    // Same guard as /api/netem: only the dashboard itself can start viewers.
    if (req.headers["content-type"] !== "application/json") throw new Error("expected application/json");
    const { count } = await readJsonBody(req);
    relay.setViewers(count);
    sendJson(res, relay.snapshot());
}

async function handleEdge(req, res) {
    if (!relay?.setEdge) {
        res.writeHead(404).end();
        return;
    }
    if (req.method !== "POST") {
        res.writeHead(405).end();
        return;
    }
    // Same guard as /api/netem: only the dashboard itself can stop an edge.
    if (req.headers["content-type"] !== "application/json") throw new Error("expected application/json");
    const { edge, running } = await readJsonBody(req);
    relay.setEdge(edge, running === true);
    sendJson(res, relay.snapshot());
}

// Forwards /hls/<path> to `moq export hls` on the container's loopback, so the
// browser loads HLS from the same origin as the page (no CORS setup needed).
function proxyHls(req, res) {
    const path = req.url.slice("/hls".length);
    const upstream = request({ host: "127.0.0.1", port: HLS_PORT, path, method: req.method }, (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
    });
    upstream.on("error", (err) => {
        if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
        res.end(`HLS server: ${err.message}\n`);
    });
    // Stop the upstream request too when the browser goes away (hls.js aborts
    // segment loads on a level switch or seek).
    res.on("close", () => upstream.destroy());
    upstream.end();
}

// Forwards /api/fetch/<track>?group=N to the relay's HTTP /fetch, which answers
// with one group of the track (its frames, back to back) through a MoQ FETCH,
// not a subscription. Same origin as the page, so the browser needs no CORS, and
// the relay's loopback address, so --netem never shapes it. Only names and
// numbers get through: nothing from the request reaches the path unchecked.
function proxyFetch(req, res, pathname) {
    const track = pathname.slice("/api/fetch/".length);
    const group = new URL(req.url, "http://localhost").searchParams.get("group") ?? "latest";
    if (!/^[\w.-]+$/.test(track) || !/^(\d+|latest)$/.test(group)) {
        res.writeHead(400, { "content-type": "text/plain" });
        res.end("expected /api/fetch/<track>?group=<number|latest>\n");
        return;
    }
    const query = new URLSearchParams({ group });
    if (CONFIG.jwt) query.set("jwt", CONFIG.jwt);
    const path = `/fetch/${CONFIG.broadcast}/${track}?${query}`;
    const upstream = request({ host: "127.0.0.1", port: CONFIG.relayPort, path, method: req.method }, (up) => {
        res.writeHead(up.statusCode ?? 502, { "content-type": "application/octet-stream", "cache-control": "no-store" });
        up.pipe(res);
    });
    upstream.on("error", (err) => {
        if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
        res.end(`relay: ${err.message}\n`);
    });
    res.on("close", () => upstream.destroy());
    upstream.end();
}

function serveStatic(req, res, pathname) {
    let decoded;
    try {
        decoded = decodeURIComponent(pathname);
    } catch {
        res.writeHead(400).end();
        return;
    }
    // normalize() collapses any "..", and the prefix check below rejects whatever escapes DIST.
    let file = normalize(join(DIST, decoded));
    if (!file.startsWith(DIST) && file + sep !== DIST) {
        res.writeHead(403).end();
        return;
    }
    if (!existsSync(file) || statSync(file).isDirectory()) file = join(DIST, "index.html");
    if (!existsSync(file)) {
        res.writeHead(503, { "content-type": "text/plain" });
        res.end("Dashboard UI not built. Run `pnpm --dir dashboard build` (or rebuild the image).\n");
        return;
    }
    // Vite fingerprints everything under assets/, so it can be cached forever;
    // index.html must always be revalidated to pick up a rebuilt image.
    const immutable = file.startsWith(join(DIST, "assets") + sep);
    res.writeHead(200, {
        "content-type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream",
        "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
    });
    createReadStream(file).pipe(res);
}

const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const { pathname } = url;

    if (pathname === "/api/netem") {
        handleNetem(req, res).catch((err) => {
            res.writeHead(400, { "content-type": "text/plain" });
            res.end(`${err.message}\n`);
        });
        return;
    }

    if (pathname === "/api/relay/viewers") {
        handleViewers(req, res).catch((err) => {
            res.writeHead(400, { "content-type": "text/plain" });
            res.end(`${err.message}\n`);
        });
        return;
    }

    if (pathname === "/api/relay/edge") {
        handleEdge(req, res).catch((err) => {
            res.writeHead(400, { "content-type": "text/plain" });
            res.end(`${err.message}\n`);
        });
        return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405).end();
        return;
    }

    if (pathname.startsWith("/beacon/")) return handleBeacon(req, res, url);
    if (pathname === "/api/config") return sendJson(res, CONFIG);
    if (pathname === "/api/time") return sendJson(res, { now: Date.now() });
    if (pathname === "/api/relay" && relay) return sendJson(res, relay.snapshot());

    if (pathname === "/api/events") {
        res.writeHead(200, {
            "content-type": "text/event-stream",
            "cache-control": "no-store",
            connection: "keep-alive",
        });
        res.write("retry: 2000\n\n");
        for (const entry of backlog) res.write(`event: log\ndata: ${JSON.stringify(entry)}\n\n`);
        if (latestIngest) res.write(`event: ingest\ndata: ${JSON.stringify(latestIngest)}\n\n`);
        clients.add(res);
        req.on("close", () => clients.delete(res));
        return;
    }

    if (HLS_PORT && pathname.startsWith("/hls/")) return proxyHls(req, res);
    if (pathname.startsWith("/api/fetch/")) return proxyFetch(req, res, pathname);

    if (pathname.startsWith("/api/")) {
        res.writeHead(404).end();
        return;
    }

    serveStatic(req, res, pathname);
});

// Proxies and some browsers drop an SSE connection that stays silent too long.
setInterval(() => {
    for (const res of clients) res.write(": keepalive\n\n");
}, 15000);

if (LOG_FILE) tailLogFile(LOG_FILE);
if (INGEST_FILE) watchIngestFile(INGEST_FILE);

// No host: Node listens on "::" with IPv4 too (or on 0.0.0.0 without IPv6).
// Newer Podman versions (with pasta) can forward the port to the container over
// IPv6, and an IPv4-only server then resets the connection.
server.listen(PORT, () => {
    log(`serving on port ${PORT} (broadcast=${CONFIG.broadcast}, relay port ${CONFIG.relayPort})`);
});
