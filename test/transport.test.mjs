import assert from "node:assert/strict";
import { test } from "node:test";
import { forcesWebSocket, hideWebTransport, transportLabel, withForcedWebSocket } from "../dashboard/src/lib/transport.js";

test("transportLabel names both transports and says nothing without a session", () => {
    assert.equal(transportLabel("webtransport"), "WebTransport (QUIC)");
    assert.equal(transportLabel("websocket"), "WebSocket (TCP)");
    assert.equal(transportLabel(undefined), null);
    assert.equal(transportLabel(null), null);
    // A transport a future @moq/net adds still shows up, as its raw name.
    assert.equal(transportLabel("iroh"), "iroh");
});

test("forcesWebSocket only reacts to ?transport=websocket", () => {
    assert.equal(forcesWebSocket("?transport=websocket"), true);
    assert.equal(forcesWebSocket("?jwt=x&transport=websocket"), true);
    assert.equal(forcesWebSocket(""), false);
    assert.equal(forcesWebSocket("?transport=webtransport"), false);
    assert.equal(forcesWebSocket("?transport=WebSocket"), false);
});

test("withForcedWebSocket adds and removes the parameter, and keeps the others", () => {
    const on = withForcedWebSocket("http://localhost:8090/?jwt=abc", true);
    assert.equal(on, "http://localhost:8090/?jwt=abc&transport=websocket");
    assert.equal(withForcedWebSocket(on, false), "http://localhost:8090/?jwt=abc");
    assert.equal(withForcedWebSocket("http://localhost:8090/", false), "http://localhost:8090/");
});

test("hideWebTransport removes the global, so @moq/net dials only WebSocket", () => {
    const scope = { WebTransport: class {} };
    hideWebTransport(scope);
    assert.equal(typeof scope.WebTransport, "undefined");
});
