// stream.sh --cluster: which edge relay the browser's player uses. Pure, so
// test/cluster.test.mjs can check it without a browser.

// Returns the id of the edge to play from. The player stays on its edge while
// that edge is up, so it doesn't jump back when a stopped edge starts again. When
// its edge goes down, it moves to the first edge that is up, as a CDN client
// fails over to another edge server. With no edge up, it stays and waits.
// `nodes` is /api/relay's `nodes` list (the origin has no `id`).
export function playerEdge(nodes, current) {
    const edges = (nodes ?? []).filter((n) => n.id !== undefined);
    if (edges.length === 0) return current;
    if (edges.some((e) => e.id === current && e.up)) return current;
    return edges.find((e) => e.up)?.id ?? current;
}
