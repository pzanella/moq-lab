#!/usr/bin/env node
// Runs a repeatable chaos scenario against a running `./stream.sh ... --dashboard`
// and writes a benchmark report. It only uses the dashboard's HTTP API, so it
// runs on the host with plain Node and no dependencies.
//
//   node scenario.mjs <name> [--dashboard http://localhost:8080] [--out report.json]
//   node scenario.mjs --list
//
// It runs the scenario's steps on time (viewers, netem profiles, edge stop and
// start), reads /api/relay once per second, and at the end writes the report
// (JSON with per-step stats and all samples, plus the samples as CSV) and prints
// a short table. The scenarios and the math live in lib/scenario.mjs.
// See docs/scenarios.md.
import { writeFileSync } from "node:fs";
import {
    describeStep,
    formatTable,
    missingNeeds,
    parseCli,
    SCENARIOS,
    sampleFromRelay,
    stepIndexAt,
    summarize,
    toCsv,
    validateScenario,
} from "./lib/scenario.mjs";

const SAMPLE_MS = 1000;

function listScenarios() {
    for (const [name, s] of Object.entries(SCENARIOS)) {
        const needs = s.needs?.length ? ` (needs ${s.needs.join(", ")})` : "";
        console.log(`  ${name.padEnd(14)} ${s.duration} s${needs}: ${s.description}`);
    }
}

let opts;
try {
    opts = parseCli(process.argv.slice(2));
} catch (err) {
    console.error(`scenario: ${err.message}`);
    process.exit(2);
}
if (opts.list || !opts.name) {
    console.log("Usage: node scenario.mjs <name> [--dashboard http://localhost:8080] [--out report.json]\n\nScenarios:");
    listScenarios();
    process.exit(opts.list ? 0 : 2);
}
const scenario = SCENARIOS[opts.name];
if (!scenario) {
    console.error(`scenario: no scenario "${opts.name}". Pick one of:`);
    listScenarios();
    process.exit(2);
}
validateScenario(opts.name, scenario);

const started = Date.now();
const elapsed = () => (Date.now() - started) / 1000;
const log = (msg) => console.log(`[${elapsed().toFixed(1).padStart(5)}s] ${msg}`);

async function api(path, body) {
    const res = await fetch(`${opts.dashboard}${path}`, {
        method: body ? "POST" : "GET",
        // The dashboard only accepts POSTs with this content type (its CSRF guard).
        headers: body ? { "content-type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`${body ? "POST" : "GET"} ${path}: HTTP ${res.status}`);
    return res.json();
}

async function runStep(step) {
    if (step.viewers !== undefined) await api("/api/relay/viewers", { count: step.viewers });
    else if (step.netem !== undefined) await api("/api/netem", { profile: step.netem });
    else if (step.edge !== undefined) await api("/api/relay/edge", { edge: step.edge, running: step.running });
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

let config;
try {
    config = await api("/api/config");
} catch (err) {
    console.error(`scenario: cannot reach the dashboard at ${opts.dashboard} (${err.message}).`);
    console.error("Start a stream with ./stream.sh <name> --dashboard first, or pass --dashboard URL.");
    process.exit(1);
}
const missing = missingNeeds(scenario, config);
if (missing.length) {
    console.error(`scenario ${opts.name}: can't run on this stream:`);
    for (const m of missing) console.error(`  - ${m}`);
    process.exit(1);
}
// Put the network back the way it was at the end, so a scenario leaves no trace.
const netemBefore = config.netem ? (await api("/api/netem")).profile : null;

console.log(`Scenario ${opts.name} (${scenario.duration} s): ${scenario.description}`);
const samples = [];
let relayError = null;
const sampler = setInterval(async () => {
    const t = Math.round(elapsed() * 10) / 10;
    try {
        samples.push(sampleFromRelay(await api("/api/relay"), t, stepIndexAt(scenario.steps, t)));
        relayError = null;
    } catch (err) {
        // Log a failing /api/relay once, not every second.
        if (relayError !== err.message) log(`sample failed: ${err.message}`);
        relayError = err.message;
    }
}, SAMPLE_MS);

let stopping = false;
async function cleanUp() {
    clearInterval(sampler);
    const undo = [api("/api/relay/viewers", { count: 0 })];
    for (const e of config.cluster?.edges ?? []) undo.push(api("/api/relay/edge", { edge: e.id, running: true }));
    if (netemBefore && scenario.steps.some((s) => s.netem !== undefined))
        undo.push(api("/api/netem", { profile: netemBefore }));
    await Promise.allSettled(undo);
}
process.on("SIGINT", async () => {
    if (stopping) process.exit(130);
    stopping = true;
    log("interrupted: stopping viewers and restoring the stream");
    await cleanUp();
    process.exit(130);
});

for (const [i, step] of scenario.steps.entries()) {
    await wait(started + step.at * 1000 - Date.now());
    try {
        await runStep(step);
        log(`step ${i + 1}/${scenario.steps.length}: ${describeStep(step)}`);
    } catch (err) {
        log(`step ${i + 1}/${scenario.steps.length}: ${describeStep(step)} FAILED (${err.message})`);
    }
}
await wait(started + scenario.duration * 1000 - Date.now());
log("done, cleaning up");
await cleanUp();

const steps = summarize(scenario, samples);
const report = {
    scenario: opts.name,
    description: scenario.description,
    dashboard: opts.dashboard,
    startedAt: new Date(started).toISOString(),
    durationSeconds: scenario.duration,
    stream: { broadcast: config.broadcast, mode: config.mode, cluster: Boolean(config.cluster), netem: netemBefore },
    steps,
    samples,
};
const csvPath = `${opts.out.replace(/\.json$/, "")}.csv`;
writeFileSync(opts.out, `${JSON.stringify(report, null, 2)}\n`);
writeFileSync(csvPath, toCsv(samples));

console.log(`\n${formatTable(steps)}\n`);
console.log(`Report: ${opts.out} (${samples.length} samples), CSV: ${csvPath}`);
