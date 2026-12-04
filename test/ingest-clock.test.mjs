import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createIngestClock } from "../lib/ingest-clock.mjs";

function setup(t, now) {
    t.mock.timers.enable({ apis: ["Date"], now });
    const file = join(mkdtempSync(join(tmpdir(), "moq-lab-")), "ingest.json");
    return { tick: createIngestClock(file), read: () => JSON.parse(readFileSync(file, "utf8")) };
}

test("without a file the clock does nothing", () => {
    assert.doesNotThrow(() => createIngestClock("")(1.5));
});

test("startLagMs is how late the first frame passed, compared with the source pace", (t) => {
    const { tick, read } = setup(t, 100_000);
    tick(0); // first frame at wall 100.0 s
    t.mock.timers.tick(700);
    tick(1); // media 1 s at wall 100.7 s: the pace says media 0 was due at 99.7 s
    assert.deepEqual(read(), { startLagMs: 300 });

    t.mock.timers.tick(1000);
    tick(1.5); // a frame behind the pace does not change the figure
    assert.deepEqual(read(), { startLagMs: 300 });
});

test("a jump back in media time starts a new run", (t) => {
    const { tick, read } = setup(t, 10_000);
    tick(10);
    t.mock.timers.tick(1000);
    tick(12);
    assert.deepEqual(read(), { startLagMs: 1000 });

    t.mock.timers.tick(1000);
    tick(0); // restart (e.g. a new SSAI pass)
    assert.deepEqual(read(), { startLagMs: 0 });
});
