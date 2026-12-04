#!/usr/bin/env node
// Network profiles for stream.sh --netem: Linux netem on what the relay sends to
// its viewers (players, the dashboard page, the host-side SGAI scripts). Only the
// relay -> viewer direction is shaped, so a delay is one way.
//
// Where that traffic flows depends on Podman. With rootful Podman (or a real
// network) it leaves through eth0. With rootless Podman, the port forwarder hands
// it to the relay inside the container, so it never leaves the container: it goes
// over lo. Over IPv4 it arrives on the container's own IP. Over IPv6 (newer Podman
// with pasta, for a viewer that connects to the host's ::1) it arrives on ::1.
// lo also carries the ingest pipeline (`moq import` to the relay), which must stay
// clean, so publishers inside the container connect to 127.0.0.1 (see RELAY_URL in
// run-stream.sh). Both interfaces get the same setup: a prio qdisc whose third band
// is netem, and u32 filters that send only packets from the relay port there -- on
// lo, only those to the container's own IPv4 address or to an IPv6 address.
//
// The profiles live only here. run-stream.sh applies one at startup, and the
// dashboard server switches between them at runtime. Callers pass a profile name,
// never a raw tc command, and tc runs without a shell.
//
// Usage: MOQ_LAB_NETEM_PORT=4443 node lib/netem.mjs <profile>
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

// netem arguments for each profile. `off` removes the shaping.
export const PROFILES = {
    off: { label: "Off", args: null },
    mobile: { label: "Mobile (60 ms ± 20 ms, 0.5% loss, 8 Mbit/s)", args: ["delay", "60ms", "20ms", "loss", "0.5%", "rate", "8mbit"] },
    lossy: { label: "Lossy (3% loss)", args: ["loss", "3%"] },
    congested: { label: "Congested (40 ms ± 10 ms, 1% loss, 3 Mbit/s)", args: ["delay", "40ms", "10ms", "loss", "1%", "rate", "3mbit"] },
    satellite: { label: "Satellite (300 ms ± 20 ms, 10 Mbit/s)", args: ["delay", "300ms", "20ms", "rate", "10mbit"] },
};

// Every packet goes to band 1 unless a filter picks it; band 3 holds netem.
const PRIOMAP = Array(16).fill("0");

function relayPort() {
    const port = Number(process.env.MOQ_LAB_NETEM_PORT);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error("MOQ_LAB_NETEM_PORT is not set to the relay port");
    return port;
}

// The interface of the default route (eth0 in a Podman container), its IPv4
// address, and its global IPv6 address (if it has one).
async function defaultInterface() {
    const { stdout: route } = await run("ip", ["route", "show", "default"]);
    const dev = route.match(/\bdev (\S+)/)?.[1] ?? "eth0";
    const { stdout: addr4 } = await run("ip", ["-4", "-o", "addr", "show", "dev", dev]);
    const ip = addr4.match(/\binet (\d+\.\d+\.\d+\.\d+)/)?.[1];
    const { stdout: addr6 } = await run("ip", ["-6", "-o", "addr", "show", "dev", dev, "scope", "global"]).catch(() => ({ stdout: "" }));
    const ip6 = addr6.match(/\binet6 ([0-9a-f:]+)\//)?.[1];
    return { dev, ip, ip6 };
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
    const port = String(relayPort());
    const { dev, ip, ip6 } = await defaultInterface();
    await shape(dev, profile.args, [
        ["ip", "match", "ip", "sport", port, "0xffff"],
        ["ipv6", "match", "ip6", "sport", port, "0xffff"],
    ]);
    const loFilters = [["ipv6", "match", "ip6", "sport", port, "0xffff", "match", "ip6", "dst", "::1/128"]];
    if (ip) loFilters.push(["ip", "match", "ip", "sport", port, "0xffff", "match", "ip", "dst", `${ip}/32`]);
    if (ip6) loFilters.push(["ipv6", "match", "ip6", "sport", port, "0xffff", "match", "ip6", "dst", `${ip6}/128`]);
    await shape("lo", profile.args, loFilters);
    return currentShaping();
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
