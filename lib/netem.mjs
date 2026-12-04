#!/usr/bin/env node
// Network profiles for stream.sh --netem: Linux netem on what the relay sends to
// its viewers (players, the dashboard page, sgai/debug-subscriber.mjs). Only the
// relay -> viewer direction is shaped, so a delay is one way.
//
// Where that traffic flows depends on Podman. With rootful Podman (or a real
// network) it leaves through eth0. With rootless Podman, the port forwarder hands
// it to the relay inside the container, so it never leaves the container: it goes
// over lo, to an address of eth0. Over IPv4 that is the container's own IP. Over
// IPv6 (newer Podman with pasta, for a viewer that connects to the host's ::1) it
// is eth0's link-local address. lo also carries the ingest pipeline (`moq import`
// to the relay on 127.0.0.1, see RELAY_URL in run-stream.sh), which must stay
// clean. Both interfaces get the same setup: a prio qdisc whose third band is
// netem, and u32 filters that send only packets from the relay port there -- on
// lo, only those to an address of eth0.
//
// The profiles live only here. run-stream.sh applies one at startup, and the
// dashboard server switches between them at runtime. Callers pass a profile name,
// never a raw tc command, and tc runs without a shell.
//
// Usage: MOQ_LAB_NETEM_PORT=4443 node lib/netem.mjs <profile>
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

// netem arguments for each profile. `off` removes the shaping. A profile with
// `protocol: "udp"` only touches UDP from the relay port, which is QUIC (and so
// WebTransport). TCP on the same port (the relay's HTTP API and its WebSocket
// fallback) stays clean.
export const PROFILES = {
    off: { label: "Off", args: null },
    mobile: { label: "Mobile (60 ms ± 20 ms, 0.5% loss, 8 Mbit/s)", args: ["delay", "60ms", "20ms", "loss", "0.5%", "rate", "8mbit"] },
    lossy: { label: "Lossy (3% loss)", args: ["loss", "3%"] },
    congested: { label: "Congested (40 ms ± 10 ms, 1% loss, 3 Mbit/s)", args: ["delay", "40ms", "10ms", "loss", "1%", "rate", "3mbit"] },
    satellite: { label: "Satellite (300 ms ± 20 ms, 10 Mbit/s)", args: ["delay", "300ms", "20ms", "rate", "10mbit"] },
    // Like a network that blocks UDP: every QUIC packet from the relay is lost, so
    // a new session can't finish its QUIC handshake and @moq/net uses WebSocket.
    "udp-blocked": { label: "UDP blocked (QUIC dropped, WebSocket only)", args: ["loss", "100%"], protocol: "udp" },
};

// Every packet goes to band 1 unless a filter picks it; band 3 holds netem.
const PRIOMAP = Array(16).fill("0");

function relayPort() {
    const port = Number(process.env.MOQ_LAB_NETEM_PORT);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error("MOQ_LAB_NETEM_PORT is not set to the relay port");
    return port;
}

// The interface of the default route (eth0 in a Podman container), its IPv4
// address, and its IPv6 addresses (link-local included).
async function defaultInterface() {
    const { stdout: route } = await run("ip", ["route", "show", "default"]);
    const dev = route.match(/\bdev (\S+)/)?.[1] ?? "eth0";
    const { stdout: addr4 } = await run("ip", ["-4", "-o", "addr", "show", "dev", dev]);
    const ip = addr4.match(/\binet (\d+\.\d+\.\d+\.\d+)/)?.[1];
    const { stdout: addr6 } = await run("ip", ["-6", "-o", "addr", "show", "dev", dev]).catch(() => ({ stdout: "" }));
    const ip6s = [...addr6.matchAll(/\binet6 ([0-9a-f:]+)\//g)].map((m) => m[1]);
    return { dev, ip, ip6s };
}

// `filters` is a list of [protocol, ...u32 match arguments].
async function shape(dev, args, filters) {
    // Nothing to delete is fine: the result is the same.
    await run("tc", ["qdisc", "del", "dev", dev, "root"]).catch(() => {});
    if (!args) return;
    await run("tc", ["qdisc", "add", "dev", dev, "root", "handle", "1:", "prio", "bands", "3", "priomap", ...PRIOMAP]);
    await run("tc", ["qdisc", "add", "dev", dev, "parent", "1:3", "handle", "30:", "netem", ...args]);
    for (const [i, [protocol, ...match]] of filters.entries()) {
        const prio = String(i + 1);
        await run("tc", ["filter", "add", "dev", dev, "parent", "1:", "protocol", protocol, "prio", prio, "u32", ...match, "flowid", "1:3"]);
    }
}

export async function applyProfile(name) {
    // Object.hasOwn: a name like "constructor" is not a profile.
    const profile = Object.hasOwn(PROFILES, name) ? PROFILES[name] : undefined;
    if (!profile) throw new Error(`unknown network profile '${name}' (one of: ${Object.keys(PROFILES).join(", ")})`);
    const port = relayPort();
    const { dev, ip, ip6s } = await defaultInterface();
    const filters = buildFilters({ port, ip, ip6s, protocol: profile.protocol });
    await shape(dev, profile.args, filters.dev);
    if (filters.lo.length > 0) await shape("lo", profile.args, filters.lo);
    return currentShaping();
}

// IP protocol numbers for u32's `match ip protocol` and `match ip6 protocol`.
const IP_PROTOCOL = { udp: "17" };

// The u32 filters for the default interface (`dev`) and for `lo`, as
// [protocol, ...match arguments]. Kept apart from tc so tests can check them.
// With `protocol` ("udp") the filters also check the IP protocol, so only that
// protocol from the relay port is shaped. Without it, TCP and UDP both are.
export function buildFilters({ port, ip, ip6s = [], protocol }) {
    const sport = String(port);
    const proto = protocol ? IP_PROTOCOL[protocol] : undefined;
    if (protocol && !proto) throw new Error(`unknown IP protocol '${protocol}'`);
    // `ip6 protocol` reads the IPv6 next header. The relay sends no extension
    // headers, so for its packets that is the UDP or TCP header.
    const v4 = ["match", "ip", "sport", sport, "0xffff", ...(proto ? ["match", "ip", "protocol", proto, "0xff"] : [])];
    const v6 = ["match", "ip6", "sport", sport, "0xffff", ...(proto ? ["match", "ip6", "protocol", proto, "0xff"] : [])];
    const lo = [];
    if (ip) lo.push(["ip", ...v4, "match", "ip", "dst", `${ip}/32`]);
    for (const ip6 of ip6s) lo.push(["ipv6", ...v6, "match", "ip6", "dst", `${ip6}/128`]);
    return {
        dev: [
            ["ip", ...v4],
            ["ipv6", ...v6],
        ],
        lo,
    };
}

// The netem qdisc tc reports, e.g. "qdisc netem 30: parent 1:3 ... delay 60ms 20ms loss 0.5%".
export async function currentShaping() {
    const { stdout } = await run("tc", ["qdisc", "show", "dev", "lo"]);
    return stdout.split("\n").find((line) => line.includes("netem"))?.trim() ?? "";
}

if (import.meta.url === `file://${process.argv[1]}`) {
    try {
        console.log(await applyProfile(process.argv[2]));
    } catch (err) {
        console.error(`--netem: ${err.stderr?.trim() || err.message}`);
        process.exit(1);
    }
}
