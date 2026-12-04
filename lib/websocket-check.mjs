#!/usr/bin/env node
// Checks that a viewer can watch the stream over the relay's WebSocket fallback.
// It connects with @moq/net, makes sure the session really is a WebSocket one,
// waits for the broadcast, and reads its catalog and one video frame.
//
// Node has no WebTransport, so @moq/net dials only the WebSocket (over TCP, on the
// relay port, served by moq-relay's [web.http] listener). That is what Safari and a
// network that blocks UDP get too. CI runs it with stream.sh's udp-blocked profile
// on, to show that nothing here needs UDP.
//
// Usage: node lib/websocket-check.mjs <relay url, e.g. http://localhost:4443/> <broadcast>
// Needs Node 22 or newer, for the global WebSocket.
import * as Moq from "@moq/net";

const TIMEOUT_MS = 20000;
// hang's catalog track name (same as dashboard/src/lib/monitor.js).
const CATALOG_TRACK = "catalog.json";

const [url, name] = process.argv.slice(2);
if (!url || !name) {
    console.error("usage: websocket-check.mjs <relay url> <broadcast>");
    process.exit(1);
}

async function check() {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const origin = new Moq.Origin.Producer();
    const conn = await Moq.Connection.connect({ url: new URL(url), consume: origin, signal });
    try {
        if (conn.transport !== "websocket") throw new Error(`expected a WebSocket session, got ${conn.transport}`);
        console.log(`connected over ${conn.transport} (${conn.version})`);

        // Subscribing before the relay announced the broadcast gets the stream reset
        // instead of queued, so wait for the announce first.
        const request = origin.request(Moq.Path.from(name), { announced: true });
        const timeout = new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
        let broadcast = request.active.peek();
        while (!broadcast) {
            await Promise.race([request.active.changed(), timeout]);
            broadcast = request.active.peek();
        }

        const catalogTrack = broadcast.track(CATALOG_TRACK).subscribe({ priority: 0 }).ordered();
        const catalogFrame = await Promise.race([catalogTrack.readFrame(), timeout]);
        if (!catalogFrame) throw new Error("the catalog track ended before its first frame");
        const catalog = JSON.parse(new TextDecoder().decode(catalogFrame.payload));
        const rendition = Object.keys(catalog?.video?.renditions ?? {})[0];
        if (!rendition) throw new Error("the catalog has no video rendition");

        const video = broadcast.track(rendition).subscribe({ priority: 1 }).ordered();
        const frame = await Promise.race([video.readFrame(), timeout]);
        if (!frame) throw new Error(`video track ${rendition} ended before its first frame`);
        console.log(`read the catalog and a ${frame.payload.byteLength}-byte frame of ${rendition}`);
    } finally {
        conn.close();
    }
}

try {
    await check();
    process.exit(0);
} catch (err) {
    console.error(`websocket check failed: ${err?.message ?? err}`);
    process.exit(1);
}
