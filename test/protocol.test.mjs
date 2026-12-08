import assert from "node:assert/strict";
import { test } from "node:test";
import {
    DEFAULT_IETF_VERSION,
    FORCEABLE_VERSIONS,
    filterProtocols,
    forcedProtocol,
    parseVersion,
    protocolLabel,
    restrictProtocols,
    withForcedProtocol,
} from "../dashboard/src/lib/protocol.js";

test("parseVersion splits both families and refuses other names", () => {
    assert.deepEqual(parseVersion("moq-lite-06"), { family: "moq-lite", draft: 6, ietf: false, wip: false });
    assert.deepEqual(parseVersion("moq-transport-17"), { family: "moq-transport", draft: 17, ietf: true, wip: false });
    assert.deepEqual(parseVersion("moq-lite-07-wip"), { family: "moq-lite", draft: 7, ietf: false, wip: true });
    assert.equal(parseVersion("moqt-17"), null);
    assert.equal(parseVersion("unknown(0xff0dad09)"), null);
    assert.equal(parseVersion(undefined), null);
});

test("protocolLabel shows the IETF draft number and keeps moq-lite names", () => {
    assert.equal(protocolLabel("moq-lite-06"), "moq-lite-06");
    assert.equal(protocolLabel("moq-transport-17"), "moq-transport-draft-17");
    assert.equal(protocolLabel("moq-transport-7"), "moq-transport-draft-07");
    // A name a future @moq/net adds still shows up, as it is.
    assert.equal(protocolLabel("moq-next-01"), "moq-next-01");
    assert.equal(protocolLabel(null), null);
});

test("forcedProtocol only accepts versions this page can force", () => {
    assert.equal(forcedProtocol("?protocol=moq-transport-21"), "moq-transport-21");
    assert.equal(forcedProtocol("?jwt=x&protocol=moq-lite-06"), "moq-lite-06");
    assert.equal(forcedProtocol(""), null);
    // draft-14 is negotiated in SETUP, where @moq/net offers moq-lite-02 first.
    assert.equal(forcedProtocol("?protocol=moq-transport-14"), null);
    assert.equal(forcedProtocol("?protocol=toString"), null);
    assert.ok(Object.hasOwn(FORCEABLE_VERSIONS, DEFAULT_IETF_VERSION));
});

test("withForcedProtocol adds and removes the parameter, and keeps the others", () => {
    const on = withForcedProtocol("http://localhost:8090/?transport=websocket", "moq-transport-21");
    assert.equal(on, "http://localhost:8090/?transport=websocket&protocol=moq-transport-21");
    assert.equal(withForcedProtocol(on, null), "http://localhost:8090/?transport=websocket");
});

test("filterProtocols keeps one ALPN, bare or behind a QMux prefix", () => {
    const offered = ["qmux-01.moq-lite-06", "qmux-01.moqt-21", "qmux-00.moqt-21", "moqt-21", "qmux-01", "webtransport"];
    assert.deepEqual(filterProtocols(offered, "moqt-21"), ["qmux-01.moqt-21", "qmux-00.moqt-21", "moqt-21"]);
    // moqt-2 must not match moqt-21.
    assert.deepEqual(filterProtocols(offered, "moqt-2"), []);
    assert.deepEqual(filterProtocols("qmux-01.moqt-21", "moqt-21"), ["qmux-01.moqt-21"]);
});

test("restrictProtocols trims the handshake of every transport constructor", () => {
    class Fake {
        constructor(url, arg) {
            this.url = url;
            this.arg = arg;
        }
    }
    const scope = { WebTransport: class extends Fake {}, WebSocket: class extends Fake {}, WebSocketStream: class extends Fake {} };
    restrictProtocols("moq-transport-21", scope);

    const wt = new scope.WebTransport("https://relay/", { protocols: ["moq-lite-06", "moqt-21"], allowPooling: false });
    assert.deepEqual(wt.arg, { protocols: ["moqt-21"], allowPooling: false });
    assert.ok(wt instanceof scope.WebTransport);

    const ws = new scope.WebSocket("ws://relay/", ["qmux-01.moq-lite-06", "qmux-01.moqt-21", "webtransport"]);
    assert.deepEqual(ws.arg, ["qmux-01.moqt-21"]);

    const wss = new scope.WebSocketStream("ws://relay/", { protocols: ["qmux-01.moqt-21", "qmux-01"] });
    assert.deepEqual(wss.arg, { protocols: ["qmux-01.moqt-21"] });

    // A scope without WebTransport (Node, Safari) stays without it.
    const bare = {};
    restrictProtocols("moq-lite-06", bare);
    assert.equal(bare.WebTransport, undefined);
    assert.throws(() => restrictProtocols("moq-transport-14", {}), /cannot force/);
});
