import assert from "node:assert/strict";
import { test } from "node:test";
import { parseEdges, pickEdge } from "../dashboard/server/relay.mjs";
import { playerEdge } from "../dashboard/src/lib/cluster.js";

test("parseEdges: reads port and internal listener, numbered from 1", () => {
    assert.deepEqual(parseEdges("4444=127.0.0.1:9102,4445=127.0.0.1:9103"), [
        { id: 1, port: 4444, internal: "127.0.0.1:9102" },
        { id: 2, port: 4445, internal: "127.0.0.1:9103" },
    ]);
});

test("parseEdges: no value means no cluster", () => {
    assert.deepEqual(parseEdges(undefined), []);
    assert.deepEqual(parseEdges(""), []);
});

test("parseEdges: refuses a bad entry", () => {
    assert.throws(() => parseEdges("abc=127.0.0.1:9102"), /bad entry/);
    assert.throws(() => parseEdges("4444"), /bad entry/);
});

const counts = (entries) => new Map(entries);

test("pickEdge: the up edge with the fewest viewers, the first one on a tie", () => {
    const edges = [
        { id: 1, up: true },
        { id: 2, up: true },
    ];
    assert.equal(pickEdge(edges, counts([])), 1);
    assert.equal(pickEdge(edges, counts([[1, 3], [2, 2]])), 2);
    assert.equal(pickEdge(edges, counts([[1, 2], [2, 2]])), 1);
});

test("pickEdge: skips edges that are down, and null when none is up", () => {
    assert.equal(pickEdge([{ id: 1, up: false }, { id: 2, up: true }], counts([[2, 9]])), 2);
    assert.equal(pickEdge([{ id: 1, up: false }, { id: 2, up: false }], counts([])), null);
});

test("pickEdge: avoids the edge a viewer just lost, unless it is the only one up", () => {
    const edges = [
        { id: 1, up: true },
        { id: 2, up: true },
    ];
    assert.equal(pickEdge(edges, counts([[2, 5]]), 1), 2);
    assert.equal(pickEdge([{ id: 1, up: true }, { id: 2, up: false }], counts([]), 1), 1);
});

const nodes = (up1, up2) => [
    { name: "origin", port: 4443, up: true },
    { name: "edge 1", id: 1, port: 4444, up: up1 },
    { name: "edge 2", id: 2, port: 4445, up: up2 },
];

test("playerEdge: stays on its edge while it is up", () => {
    assert.equal(playerEdge(nodes(true, true), 1), 1);
    assert.equal(playerEdge(nodes(true, true), 2), 2);
});

test("playerEdge: moves to an edge that is up when its edge stops", () => {
    assert.equal(playerEdge(nodes(false, true), 1), 2);
    assert.equal(playerEdge(nodes(true, false), 2), 1);
});

test("playerEdge: stays when no edge is up or there is no cluster data yet", () => {
    assert.equal(playerEdge(nodes(false, false), 1), 1);
    assert.equal(playerEdge(undefined, 1), 1);
    assert.equal(playerEdge([{ name: "origin", port: 4443, up: true }], 1), 1);
});
