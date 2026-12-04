import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMetrics } from "../dashboard/server/relay.mjs";

test("parseMetrics: reads name, labels, and value, and skips comments", () => {
    const text = [
        "# HELP moq_relay_bytes_total Media payload bytes transferred.",
        "# TYPE moq_relay_bytes_total counter",
        'moq_relay_bytes_total{tier="",role="publisher"} 1234',
        'moq_relay_sessions_opened_total{tier=""} 3',
        "moq_relay_draining_sessions 0",
        "",
    ].join("\n");
    assert.deepEqual(parseMetrics(text), [
        { name: "moq_relay_bytes_total", labels: { tier: "", role: "publisher" }, value: 1234 },
        { name: "moq_relay_sessions_opened_total", labels: { tier: "" }, value: 3 },
        { name: "moq_relay_draining_sessions", labels: {}, value: 0 },
    ]);
});

test("parseMetrics: a float value stays a number", () => {
    const [row] = parseMetrics('moq_relay_accept_stalled_seconds{listener="web"} 0.25');
    assert.equal(row.value, 0.25);
});
