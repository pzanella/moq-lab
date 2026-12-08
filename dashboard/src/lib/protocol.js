// Which MoQ wire protocol a session speaks, and the "Force IETF draft" switch.
//
// The relay and @moq/net speak two protocol families:
//   - moq-lite (moq-dev's own, smaller protocol): "moq-lite-06" and older.
//   - moq-transport (the IETF draft, draft-ietf-moq-transport-NN): "moq-transport-17".
// The client offers a list of ALPN names (one per version) on the WebTransport
// or WebSocket handshake, and the relay picks one. With @moq/net 0.4.8 and
// moq-relay 0.17.19 that is moq-lite-06, the first entry of both lists.
// Connection.version holds the picked name, in the forms above.

// The URL parameter that forces one version: ?protocol=moq-transport-21.
export const PROTOCOL_PARAM = "protocol";

// What "Force IETF draft" picks: the newest published draft both @moq/net 0.4.8
// and moq-relay 0.17.19 speak (draft-22 exists in the code, but is not published).
export const DEFAULT_IETF_VERSION = "moq-transport-21";

// The versions this page can force, with the ALPN @moq/net 0.4.8 offers for each
// one (ietf/version.js and lite/version.js in the npm package). moq-transport-14
// is missing on purpose: its ALPN ("moq-00") leaves the choice to the SETUP
// message, where @moq/net always offers moq-lite-02 first, so the relay never
// picks draft-14 for a browser. moq-cli can still force it (--connect-version).
export const FORCEABLE_VERSIONS = {
    "moq-lite-03": "moq-lite-03",
    "moq-lite-04": "moq-lite-04",
    "moq-lite-05": "moq-lite-05",
    "moq-lite-06": "moq-lite-06",
    "moq-transport-15": "moqt-15",
    "moq-transport-16": "moqt-16",
    "moq-transport-17": "moqt-17",
    "moq-transport-18": "moqt-18",
    "moq-transport-19": "moqt-19",
    "moq-transport-20": "moqt-20",
    "moq-transport-21": "moqt-21",
    "moq-transport-22": "moqt-22",
};

// Splits a version name into its family and draft number, or null when the name
// is not one of the two families. "moq-lite-07-wip" is draft 7, work in progress.
export function parseVersion(name) {
    const match = /^(moq-lite|moq-transport)-(\d+)(-wip)?$/.exec(name ?? "");
    if (!match) return null;
    return {
        family: match[1],
        draft: Number(match[2]),
        ietf: match[1] === "moq-transport",
        wip: Boolean(match[3]),
    };
}

// A label for the badge: "moq-lite-06", or "moq-transport-draft-21" so the IETF
// draft number is easy to see. An unknown name is shown as it is; null while
// there is no session.
export function protocolLabel(name) {
    if (!name) return null;
    const version = parseVersion(name);
    if (!version?.ietf) return name;
    return `moq-transport-draft-${String(version.draft).padStart(2, "0")}`;
}

// The version the page URL forces, or null when it forces none (or names a
// version this page can't force).
export function forcedProtocol(search) {
    const name = new URLSearchParams(search).get(PROTOCOL_PARAM);
    return name && Object.hasOwn(FORCEABLE_VERSIONS, name) ? name : null;
}

// The same page URL with a version forced, or with no version forced (null).
export function withForcedProtocol(href, name) {
    const url = new URL(href);
    if (name) url.searchParams.set(PROTOCOL_PARAM, name);
    else url.searchParams.delete(PROTOCOL_PARAM);
    return url.toString();
}

// Keeps only the handshake entries for one ALPN. WebTransport offers bare ALPNs
// ("moqt-21"). The WebSocket fallback offers them with a QMux prefix
// ("qmux-01.moqt-21"), plus bare QMux names ("qmux-01", "webtransport") that
// leave the choice to the SETUP message: those go too, or the relay could pick
// moq-lite there.
export function filterProtocols(offered, alpn) {
    return [].concat(offered ?? []).filter((p) => p === alpn || p.endsWith(`.${alpn}`));
}

// @moq/net 0.4.8 has no option to pick a version, and the player (<moq-watch>)
// connects by itself. So this wraps the browser's WebTransport, WebSocket and
// WebSocketStream constructors and removes every other ALPN from the handshake.
// The relay then has one choice. Like hideWebTransport, it changes every session
// on the page (monitor, player, webcam), so call it before anything connects.
/**
 * @param {string} name
 * @param {Record<string, any>} [scope] - globalThis, or a stand-in object in Node
 */
export function restrictProtocols(name, scope = globalThis) {
    const alpn = FORCEABLE_VERSIONS[name];
    if (!alpn) throw new Error(`cannot force MoQ version ${name}`);

    const wrap = (key, fix) => {
        const Original = scope[key];
        if (!Original) return;
        scope[key] = new Proxy(Original, {
            construct(target, args, newTarget) {
                return Reflect.construct(target, fix(args), newTarget);
            },
        });
    };
    // new WebTransport(url, { protocols }) and new WebSocketStream(url, { protocols })
    const fixOptions = (/** @type {any[]} */ [url, options = {}, ...rest]) => [
        url,
        options.protocols ? { ...options, protocols: filterProtocols(options.protocols, alpn) } : options,
        ...rest,
    ];
    wrap("WebTransport", fixOptions);
    wrap("WebSocketStream", fixOptions);
    // new WebSocket(url, protocols)
    wrap("WebSocket", ([url, protocols, ...rest]) => [url, protocols ? filterProtocols(protocols, alpn) : protocols, ...rest]);
}
