// Which wire transport a MoQ session uses, and the "Force WebSocket" switch.
//
// @moq/net races two transports to the relay: WebTransport (QUIC, over UDP) and,
// 500 ms later, a WebSocket (over TCP) that carries the same MoQ session with
// @moq/qmux. The first one to connect wins. A browser without WebTransport (Safari
// today) and a network that blocks UDP both end up on WebSocket.

export const TRANSPORT_LABEL = { webtransport: "WebTransport (QUIC)", websocket: "WebSocket (TCP)" };

// The URL parameter that forces WebSocket: ?transport=websocket.
export const TRANSPORT_PARAM = "transport";

// A label for @moq/net's transport name ("webtransport" or "websocket"), or null
// while there is no session.
export function transportLabel(transport) {
    if (!transport) return null;
    return TRANSPORT_LABEL[transport] ?? transport;
}

// True when the page URL asks for WebSocket only.
export function forcesWebSocket(search) {
    return new URLSearchParams(search).get(TRANSPORT_PARAM) === "websocket";
}

// The same page URL with WebSocket forced on or off.
export function withForcedWebSocket(href, on) {
    const url = new URL(href);
    if (on) url.searchParams.set(TRANSPORT_PARAM, "websocket");
    else url.searchParams.delete(TRANSPORT_PARAM);
    return url.toString();
}

// @moq/net 0.4.6 can turn the WebSocket fallback off, but not WebTransport.
// It only dials WebTransport when the global WebTransport exists, so removing
// it makes this page act like a browser without WebTransport: every session
// (the player and the dashboard's own monitor) goes over WebSocket, with no
// 500 ms wait. Call it before anything connects. Newer @moq/net versions have
// `webtransport: { enabled: false }` for this.
export function hideWebTransport(scope = globalThis) {
    delete scope.WebTransport;
}
