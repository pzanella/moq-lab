#!/usr/bin/env node
// Checks that a viewer can watch the stream with each MoQ wire protocol version:
// moq-lite (moq-dev's protocol) and the IETF moq-transport drafts. For each version
// it connects with @moq/net offering only that version, makes sure the relay
// picked it, then reads the broadcast's catalog and one video frame.
//
// It forces the version the same way the dashboard's "Force IETF draft" switch
// does (dashboard/src/lib/protocol.js): it removes every other ALPN from the
// handshake. Node has no WebTransport, so this tests the WebSocket path. CI runs
// moq-cli with --connect-version too, which tests QUIC.
//
// Usage: node lib/protocol-check.mjs <relay url, e.g. http://localhost:4443/> <broadcast> [version...]
// With no version it checks moq-lite-06 and every moq-transport draft @moq/net
// 0.4.8 can force (15 to 22). Needs Node 22 or newer, for the global WebSocket.
import * as Moq from "@moq/net";
import { FORCEABLE_VERSIONS, restrictProtocols } from "../dashboard/src/lib/protocol.js";

const TIMEOUT_MS = 20000;
// hang's catalog track name (same as dashboard/src/lib/monitor.js).
const CATALOG_TRACK = "catalog.json";
const DEFAULT_VERSIONS = ["moq-lite-06", ...Object.keys(FORCEABLE_VERSIONS).filter((v) => v.startsWith("moq-transport-"))];

const [url, name, ...asked] = process.argv.slice(2);
if (!url || !name) {
    console.error("usage: protocol-check.mjs <relay url> <broadcast> [version...]");
    process.exit(1);
}
const versions = asked.length > 0 ? asked : DEFAULT_VERSIONS;

// The wrapper replaces the global WebSocket, so keep the real one: each check
// wraps it again for its own version.
const RealWebSocket = globalThis.WebSocket;

async function check(version) {
    const scope = { WebSocket: RealWebSocket };
    restrictProtocols(version, scope);
    globalThis.WebSocket = scope.WebSocket;

    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const timeout = new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    const origin = new Moq.Origin.Producer();
    const conn = await Moq.Connection.connect({ url: new URL(url), consume: origin, signal });
    try {
        if (conn.version !== version) throw new Error(`the relay picked ${conn.version}`);

        // Subscribing before the relay announced the broadcast gets the stream reset
        // instead of queued, so wait for the announce first.
        const request = origin.request(Moq.Path.from(name), { announced: true });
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
        return `${conn.version} over ${conn.transport}: catalog and a ${frame.payload.byteLength}-byte frame of ${rendition}`;
    } finally {
        conn.close();
    }
}

let failed = 0;
for (const version of versions) {
    try {
        console.log(`ok   ${await check(version)}`);
    } catch (err) {
        failed++;
        console.error(`FAIL ${version}: ${err?.message ?? err}`);
    }
}
console.log(`${versions.length - failed} of ${versions.length} versions work`);
process.exit(failed === 0 ? 0 : 1);
