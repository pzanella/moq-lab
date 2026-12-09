import assert from "node:assert/strict";
import { test } from "node:test";
import {
    describeStep,
    formatTable,
    missingNeeds,
    parseCli,
    recoveryTime,
    SCENARIOS,
    sampleFromRelay,
    stats,
    stepIndexAt,
    summarize,
    toCsv,
    validateScenario,
} from "../lib/scenario.mjs";

test("every built-in scenario is valid", () => {
    for (const [name, s] of Object.entries(SCENARIOS)) validateScenario(name, s);
});

test("smoke needs nothing and lasts 30 s, so CI can run it on any dashboard stream", () => {
    assert.equal(SCENARIOS.smoke.needs, undefined);
    assert.equal(SCENARIOS.smoke.duration, 30);
});

test("validateScenario: refuses steps out of order, past the end, or with too many viewers", () => {
    const bad = (steps, duration = 10) => () => validateScenario("x", { steps, duration });
    assert.throws(bad([{ at: 5 }, { at: 2 }]), /go up/);
    assert.throws(bad([{ at: 10 }]), /after the end/);
    assert.throws(bad([{ at: 0, viewers: 51 }]), /0 to 50/);
    assert.throws(bad([{ at: 0, edge: 1 }]), /running/);
    assert.throws(bad([]), /at least one step/);
});

test("describeStep: one short label per action", () => {
    assert.equal(describeStep({ viewers: 25 }), "viewers 25");
    assert.equal(describeStep({ netem: "congested" }), "netem congested");
    assert.equal(describeStep({ edge: 1, running: false }), "stop edge 1");
    assert.equal(describeStep({ edge: 1, running: true }), "start edge 1");
    assert.equal(describeStep({}), "wait");
});

test("missingNeeds: reads cluster and netem from /api/config", () => {
    const plain = { cluster: null, netem: null };
    assert.deepEqual(missingNeeds(SCENARIOS.smoke, plain), []);
    assert.match(missingNeeds(SCENARIOS["edge-failover"], plain)[0], /--cluster/);
    assert.match(missingNeeds(SCENARIOS.stadium, plain)[0], /--netem/);
    assert.deepEqual(missingNeeds(SCENARIOS["edge-failover"], { cluster: { edges: [{ id: 1, port: 4444 }] } }), []);
    const netem = { netem: { mobile: "", lossy: "", congested: "", satellite: "", off: "" } };
    assert.deepEqual(missingNeeds(SCENARIOS["bad-network"], netem), []);
    assert.match(missingNeeds(SCENARIOS["bad-network"], { netem: { off: "" } })[0], /no netem profile "mobile"/);
});

test("stepIndexAt: a step runs from its own time until the next one", () => {
    const steps = [{ at: 0 }, { at: 10 }, { at: 20 }];
    assert.equal(stepIndexAt(steps, 0), 0);
    assert.equal(stepIndexAt(steps, 9.9), 0);
    assert.equal(stepIndexAt(steps, 10), 1);
    assert.equal(stepIndexAt(steps, 99), 2);
});

test("sampleFromRelay: one relay, fan-out is egress over ingress", () => {
    const s = sampleFromRelay({ subscribers: 5, viewers: 5, egress: 10, ingress: 2 }, 3, 1);
    assert.deepEqual(s, { t: 3, step: 1, viewers: 5, subscribers: 5, egress: 10, ingress: 2, fanout: 5 });
    assert.equal(sampleFromRelay({ egress: null, ingress: null }, 0, 0).fanout, null);
});

test("sampleFromRelay: with --cluster, subscribers and egress are summed over the edges", () => {
    const snap = {
        subscribers: 0,
        viewers: 20,
        egress: 4,
        ingress: 2,
        nodes: [
            { name: "origin", subscribers: 0, egress: 4 },
            { name: "edge 1", up: true, subscribers: 10, egress: 20 },
            { name: "edge 2", up: false, error: "down" },
        ],
    };
    const s = sampleFromRelay(snap, 1, 0);
    assert.equal(s.subscribers, 10);
    assert.equal(s.egress, 20);
    assert.equal(s.fanout, 10);
    assert.equal(s.originEgress, 4);
    assert.equal(s.edgesUp, 1);
});

test("stats: min/avg/max, leaving out samples without a number", () => {
    assert.deepEqual(stats([1, null, 2, 6]), { min: 1, avg: 3, max: 6 });
    assert.deepEqual(stats([1, 2]), { min: 1, avg: 1.5, max: 2 });
    assert.deepEqual(stats([null]), { min: null, avg: null, max: null });
});

test("recoveryTime: counts from the stop until the subscribers are back, after a drop", () => {
    const run = (subs) => subs.map((subscribers, i) => ({ t: 15 + i, subscribers }));
    // A stale sample right after the stop (20) does not count as recovered.
    assert.equal(recoveryTime(run([20, 10, 12, 20, 20]), 15, 20), 3);
    assert.equal(recoveryTime(run([20, 10, 10]), 15, 20), null);
    assert.equal(recoveryTime(run([20, 20]), 15, 20), 0);
});

test("summarize: per-step stats, and a recovery time for an edge stop", () => {
    const scenario = { duration: 6, steps: [{ at: 0, viewers: 4 }, { at: 3, edge: 1, running: false }] };
    const samples = [
        { t: 1, step: 0, subscribers: 4, egress: 8, ingress: 2, fanout: 4 },
        { t: 2, step: 0, subscribers: 4, egress: 8, ingress: 2, fanout: 4 },
        { t: 3, step: 1, subscribers: 2, egress: 4, ingress: 2, fanout: 2 },
        { t: 5, step: 1, subscribers: 4, egress: 8, ingress: 2, fanout: 4 },
    ];
    const [first, second] = summarize(scenario, samples);
    assert.equal(first.action, "viewers 4");
    assert.equal(first.samples, 2);
    assert.deepEqual(first.subscribers, { min: 4, avg: 4, max: 4 });
    assert.equal(first.recoverySeconds, undefined);
    assert.equal(second.until, 6);
    assert.deepEqual(second.fanout, { min: 2, avg: 3, max: 4 });
    assert.equal(second.recoverySeconds, 2);
});

test("toCsv: a header row and one row per sample, empty cells for missing values", () => {
    const csv = toCsv([{ t: 1, step: 0, viewers: 0, subscribers: 0, egress: 1.234, ingress: null, fanout: null }]);
    assert.equal(csv, "t,step,viewers,subscribers,egress,ingress,fanout,originEgress,edgesUp\n1,0,0,0,1.23,,,,\n");
});

test("formatTable: one line per step, with the recovery column for an edge stop", () => {
    const empty = { min: null, avg: null, max: null };
    const table = formatTable([
        { at: 0, until: 5, action: "viewers 5", subscribers: { min: 0, avg: 4, max: 5 }, egressMbps: { avg: 9 }, ingressMbps: { avg: 2 }, fanout: { avg: 4.5 } },
        { at: 5, until: 9, action: "stop edge 1", subscribers: empty, egressMbps: empty, ingressMbps: empty, fanout: empty, recoverySeconds: null },
    ]);
    const lines = table.split("\n");
    assert.equal(lines.length, 3);
    assert.match(lines[1], /^0-5s\s+viewers 5\s+0\/4\/5\s+9\s+2\s+4\.5x$/);
    assert.match(lines[2], /stop edge 1\s+-\/-\/-.*never$/);
});

test("parseCli: name, --dashboard, --out, and a default report file", () => {
    assert.deepEqual(parseCli(["smoke"]), { name: "smoke", dashboard: "http://localhost:8080", out: "scenario-smoke.json", list: false });
    const o = parseCli(["--dashboard", "http://localhost:18091/", "stadium", "--out", "r.json"]);
    assert.equal(o.dashboard, "http://localhost:18091");
    assert.equal(o.out, "r.json");
    assert.equal(parseCli(["--list"]).list, true);
    assert.throws(() => parseCli(["a", "b"]), /one scenario/);
    assert.throws(() => parseCli(["--out"]), /needs a value/);
    assert.throws(() => parseCli(["--bogus"]), /unknown option/);
});
