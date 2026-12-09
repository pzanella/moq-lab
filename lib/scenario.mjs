// Chaos scenarios for scenario.mjs: the built-in scenarios as plain data, and
// the pure helpers around them (checks, per-step stats, CSV, the end table).
// No network and no timers here, so the unit tests can cover all of it.
//
// A scenario is a list of steps. Each step starts `at` seconds after the start
// and lasts until the next step (the last one until `duration`). A step does one
// action on the dashboard API:
//   { viewers: N }                  POST /api/relay/viewers {"count": N}
//   { netem: "congested" }          POST /api/netem {"profile": "congested"}
//   { edge: 1, running: false }     POST /api/relay/edge (stop or start an edge)
//   {}                              nothing: only a time window to measure
import { MAX_VIEWERS } from "../dashboard/server/relay.mjs";

export const SCENARIOS = {
    smoke: {
        description: "Quick check: a few viewers come and go. Works with any --dashboard stream.",
        duration: 30,
        steps: [
            { at: 0, viewers: 0 },
            { at: 8, viewers: 5 },
            { at: 22, viewers: 0 },
        ],
    },
    stadium: {
        description: "A big match starts: 0 to 50 viewers in steps, then the network gets congested, then it clears.",
        needs: ["netem"],
        duration: 100,
        steps: [
            { at: 0, viewers: 0 },
            { at: 10, viewers: 10 },
            { at: 20, viewers: 25 },
            { at: 30, viewers: 50 },
            { at: 45, netem: "congested" },
            { at: 65, netem: "off" },
            { at: 80, viewers: 0 },
        ],
    },
    "edge-failover": {
        description: "20 viewers on two edges, edge 1 goes down, then comes back.",
        needs: ["cluster"],
        duration: 60,
        steps: [
            { at: 0, viewers: 20 },
            { at: 15, edge: 1, running: false },
            { at: 35, edge: 1, running: true },
            { at: 50, viewers: 0 },
        ],
    },
    "bad-network": {
        description: "10 viewers while the network goes through each netem profile.",
        needs: ["netem"],
        duration: 85,
        steps: [
            { at: 0, viewers: 10 },
            { at: 10, netem: "mobile" },
            { at: 25, netem: "lossy" },
            { at: 40, netem: "congested" },
            { at: 55, netem: "satellite" },
            { at: 70, netem: "off" },
        ],
    },
};

// What a step does, in a few words, for the log and the table.
export function describeStep(step) {
    if (step.viewers !== undefined) return `viewers ${step.viewers}`;
    if (step.netem !== undefined) return `netem ${step.netem}`;
    if (step.edge !== undefined) return `${step.running ? "start" : "stop"} edge ${step.edge}`;
    return "wait";
}

// Checks a scenario's shape. Throws with a clear message, so a typo in a new
// scenario fails at once and not halfway through a run.
export function validateScenario(name, s) {
    const fail = (msg) => {
        throw new Error(`scenario ${name}: ${msg}`);
    };
    if (!Array.isArray(s.steps) || s.steps.length === 0) fail("needs at least one step");
    if (!(s.duration > 0)) fail("needs a duration in seconds");
    let last = -1;
    for (const step of s.steps) {
        if (!(step.at >= 0) || step.at <= last) fail(`step times must start at 0 or later and go up (at ${step.at})`);
        if (step.at >= s.duration) fail(`step at ${step.at} s starts after the end (${s.duration} s)`);
        last = step.at;
        if (step.viewers !== undefined && !(Number.isInteger(step.viewers) && step.viewers >= 0 && step.viewers <= MAX_VIEWERS))
            fail(`viewers must be 0 to ${MAX_VIEWERS}`);
        if (step.edge !== undefined && typeof step.running !== "boolean") fail("an edge step needs running: true or false");
    }
    for (const need of s.needs ?? []) if (need !== "cluster" && need !== "netem") fail(`unknown need "${need}"`);
    return s;
}

// What the running stream is missing for this scenario, read from /api/config.
// An empty list means the scenario can run.
export function missingNeeds(scenario, config) {
    const missing = [];
    const needs = scenario.needs ?? [];
    if (needs.includes("cluster") && !config?.cluster)
        missing.push("needs a relay cluster: start the stream with ./stream.sh ... --cluster --dashboard");
    if (needs.includes("netem")) {
        if (!config?.netem) {
            missing.push("needs the network lab: start the stream with ./stream.sh ... --dashboard --netem off");
        } else {
            for (const step of scenario.steps)
                if (step.netem !== undefined && !(step.netem in config.netem))
                    missing.push(`the dashboard has no netem profile "${step.netem}"`);
        }
    }
    return missing;
}

// The index of the step that runs at `t` seconds.
export function stepIndexAt(steps, t) {
    let index = 0;
    for (let i = 0; i < steps.length; i++) if (steps[i].at <= t) index = i;
    return index;
}

// Turns one /api/relay answer into a flat sample. With --cluster, the viewers
// sit on the edges: subscribers and egress are summed over the edges (what
// reaches the viewers), and the ingress is the origin's (what the publisher
// sends in). Fan-out is how many copies go out for each copy that comes in.
export function sampleFromRelay(snap, t, step) {
    const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    const edges = (snap.nodes ?? []).filter((n) => n.name !== "origin");
    let subscribers = num(snap.subscribers);
    let egress = num(snap.egress);
    if (edges.length) {
        subscribers = edges.reduce((sum, n) => sum + (num(n.subscribers) ?? 0), 0);
        const out = edges.map((n) => num(n.egress)).filter((v) => v !== null);
        egress = out.length ? out.reduce((a, b) => a + b, 0) : null;
    }
    const ingress = num(snap.ingress);
    const sample = {
        t,
        step,
        viewers: num(snap.viewers),
        subscribers,
        egress,
        ingress,
        fanout: egress !== null && ingress ? egress / ingress : null,
    };
    if (edges.length) {
        sample.originEgress = num(snap.egress);
        sample.edgesUp = edges.filter((n) => n.up).length;
    }
    return sample;
}

const round = (v) => (v === null ? null : Math.round(v * 100) / 100);

// min, avg, and max of the numbers in `values`. A sample without a number (the
// first poll has no rate yet, or the relay did not answer) is left out.
export function stats(values) {
    const nums = values.filter((v) => typeof v === "number" && Number.isFinite(v));
    if (!nums.length) return { min: null, avg: null, max: null };
    const sum = nums.reduce((a, b) => a + b, 0);
    return { min: round(Math.min(...nums)), avg: round(sum / nums.length), max: round(Math.max(...nums)) };
}

// Seconds from `stopT` until the subscribers are back to `target`. The count must
// first drop below `target`, or the edge's sessions had not closed yet: then the
// first "back to target" would be a sample from before the failure. 0 when no
// drop was seen at all; null when they never came back.
export function recoveryTime(samples, stopT, target) {
    let dropped = false;
    for (const s of samples) {
        if (s.t < stopT || s.subscribers === null) continue;
        if (!dropped) {
            if (s.subscribers < target) dropped = true;
            continue;
        }
        if (s.subscribers >= target) return round(s.t - stopT);
    }
    return dropped ? null : 0;
}

// Per-step numbers for the report.
export function summarize(scenario, samples) {
    return scenario.steps.map((step, i) => {
        const until = scenario.steps[i + 1]?.at ?? scenario.duration;
        const own = samples.filter((s) => s.step === i);
        const summary = {
            at: step.at,
            until,
            action: describeStep(step),
            samples: own.length,
            subscribers: stats(own.map((s) => s.subscribers)),
            egressMbps: stats(own.map((s) => s.egress)),
            ingressMbps: stats(own.map((s) => s.ingress)),
            fanout: stats(own.map((s) => s.fanout)),
        };
        if (step.edge !== undefined && step.running === false) {
            // The target is how many subscribers there were just before the stop.
            const before = samples.filter((s) => s.t < step.at && s.subscribers !== null).at(-1);
            summary.recoverySeconds = before ? recoveryTime(own, step.at, before.subscribers) : null;
        }
        return summary;
    });
}

const CSV_COLUMNS = ["t", "step", "viewers", "subscribers", "egress", "ingress", "fanout", "originEgress", "edgesUp"];

// The samples as CSV, one row per second, for a spreadsheet or a plot.
export function toCsv(samples) {
    const cell = (v) => (v === undefined || v === null ? "" : typeof v === "number" ? String(round(v)) : String(v));
    const rows = [CSV_COLUMNS.join(","), ...samples.map((s) => CSV_COLUMNS.map((c) => cell(s[c])).join(","))];
    return `${rows.join("\n")}\n`;
}

// The short table printed at the end of a run.
export function formatTable(steps) {
    const fmt = (v) => (v === null || v === undefined ? "-" : String(v));
    const rows = [["time", "step", "subscribers min/avg/max", "egress Mbps", "ingress Mbps", "fan-out", "recovery"]];
    for (const s of steps) {
        rows.push([
            `${s.at}-${s.until}s`,
            s.action,
            `${fmt(s.subscribers.min)}/${fmt(s.subscribers.avg)}/${fmt(s.subscribers.max)}`,
            fmt(s.egressMbps.avg),
            fmt(s.ingressMbps.avg),
            s.fanout.avg === null ? "-" : `${s.fanout.avg}x`,
            s.recoverySeconds === undefined ? "" : s.recoverySeconds === null ? "never" : `${s.recoverySeconds}s`,
        ]);
    }
    const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => r[c].length)));
    return rows.map((r) => r.map((cell, c) => cell.padEnd(widths[c])).join("  ").trimEnd()).join("\n");
}

// `node scenario.mjs <name> [--dashboard URL] [--out FILE]`.
export function parseCli(argv) {
    const opts = { name: null, dashboard: "http://localhost:8080", out: null, list: false };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === "--list") opts.list = true;
        else if (arg === "--dashboard" || arg === "--out") {
            const value = argv[++i];
            if (!value) throw new Error(`${arg} needs a value`);
            opts[arg.slice(2)] = value;
        } else if (arg.startsWith("--")) throw new Error(`unknown option ${arg}`);
        else if (opts.name) throw new Error(`only one scenario at a time (got ${opts.name} and ${arg})`);
        else opts.name = arg;
    }
    opts.dashboard = opts.dashboard.replace(/\/+$/, "");
    opts.out ??= opts.name ? `scenario-${opts.name}.json` : null;
    return opts;
}
