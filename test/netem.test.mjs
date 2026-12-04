import assert from "node:assert/strict";
import { test } from "node:test";
import { applyProfile, buildFilters, PROFILES } from "../lib/netem.mjs";

test("buildFilters: the default interface gets one IPv4 and one IPv6 filter on the relay port", () => {
    const { dev } = buildFilters({ port: 4443 });
    assert.deepEqual(dev, [
        ["ip", "match", "ip", "sport", "4443", "0xffff"],
        ["ipv6", "match", "ip6", "sport", "4443", "0xffff"],
    ]);
});

test("buildFilters: lo only shapes traffic to the addresses of eth0", () => {
    const { lo } = buildFilters({ port: 4443, ip: "10.1.1.3", ip6s: ["fe80::1", "fd00::2"] });
    assert.deepEqual(lo, [
        ["ip", "match", "ip", "sport", "4443", "0xffff", "match", "ip", "dst", "10.1.1.3/32"],
        ["ipv6", "match", "ip6", "sport", "4443", "0xffff", "match", "ip6", "dst", "fe80::1/128"],
        ["ipv6", "match", "ip6", "sport", "4443", "0xffff", "match", "ip6", "dst", "fd00::2/128"],
    ]);
});

test("buildFilters: no address means no lo filter, so the ingest on 127.0.0.1 stays clean", () => {
    assert.deepEqual(buildFilters({ port: 4443 }).lo, []);
});

test("buildFilters: protocol udp also matches the IP protocol, so TCP on the relay port is not touched", () => {
    const { dev, lo } = buildFilters({ port: 4443, ip: "10.1.1.3", ip6s: ["fe80::1"], protocol: "udp" });
    assert.deepEqual(dev, [
        ["ip", "match", "ip", "sport", "4443", "0xffff", "match", "ip", "protocol", "17", "0xff"],
        ["ipv6", "match", "ip6", "sport", "4443", "0xffff", "match", "ip6", "protocol", "17", "0xff"],
    ]);
    assert.deepEqual(lo, [
        ["ip", "match", "ip", "sport", "4443", "0xffff", "match", "ip", "protocol", "17", "0xff", "match", "ip", "dst", "10.1.1.3/32"],
        ["ipv6", "match", "ip6", "sport", "4443", "0xffff", "match", "ip6", "protocol", "17", "0xff", "match", "ip6", "dst", "fe80::1/128"],
    ]);
});

test("buildFilters: an unknown protocol is refused, not ignored", () => {
    assert.throws(() => buildFilters({ port: 4443, protocol: "sctp" }), /unknown IP protocol/);
});

test("PROFILES: udp-blocked drops every UDP packet from the relay, and only UDP", () => {
    const profile = PROFILES["udp-blocked"];
    assert.deepEqual(profile.args, ["loss", "100%"]);
    assert.equal(profile.protocol, "udp");
    for (const [name, p] of Object.entries(PROFILES)) {
        if (name !== "udp-blocked") assert.equal(p.protocol, undefined, `${name} shapes TCP and UDP`);
    }
});

test("PROFILES: 'off' removes shaping and every other profile has netem arguments", () => {
    assert.equal(PROFILES.off.args, null);
    for (const [name, profile] of Object.entries(PROFILES)) {
        assert.ok(profile.label, `${name} has a label`);
        if (name !== "off") assert.ok(profile.args.length > 0, `${name} has netem arguments`);
    }
});

test("applyProfile: refuses unknown names, also names that exist on every object", async () => {
    for (const name of ["nope", "constructor", "__proto__"]) {
        await assert.rejects(applyProfile(name), /unknown network profile/);
    }
});
