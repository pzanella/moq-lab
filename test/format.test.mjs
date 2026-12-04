import assert from "node:assert/strict";
import { test } from "node:test";
import { DASH, duration, fixed, grade, gradeFps, mbps } from "../dashboard/src/lib/format.js";

test("fixed shows a dash when there is no value", () => {
    assert.equal(fixed(null), DASH);
    assert.equal(fixed(Number.NaN), DASH);
    assert.equal(fixed(1.234, 2), "1.23");
});

test("grade and gradeFps use the warning and critical limits", () => {
    assert.equal(grade(undefined, 1, 3), "idle");
    assert.equal(grade(0.5, 1, 3), "good");
    assert.equal(grade(1, 1, 3), "warning");
    assert.equal(grade(3, 1, 3), "critical");
    assert.equal(gradeFps(25, 25), "good");
    assert.equal(gradeFps(20, 25), "warning");
    assert.equal(gradeFps(10, 25), "critical");
    assert.equal(gradeFps(10, 0), "idle");
});

test("duration and mbps are short and readable", () => {
    assert.equal(duration(42_000), "42s");
    assert.equal(duration(125_000), "2m 5s");
    assert.equal(duration(3_660_000), "1h 1m");
    assert.equal(mbps(2_500_000), "2.50 Mbps");
    assert.equal(mbps(0), DASH);
});
