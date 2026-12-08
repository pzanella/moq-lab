# WebTransport or WebSocket

Not every viewer can use QUIC. Safari has no usable WebTransport, and some
networks (offices, hotels, some mobile carriers) block UDP. For them,
`@moq/net` has a fallback: the same MoQ session over a WebSocket, on TCP.
moq-relay serves it on its HTTP port (`[web.http]` in `run-stream.sh`'s
relay config), which is the same port number as QUIC, so nothing extra is
published.

How `@moq/net` 0.4.8 picks one
(`connection/connect.js` in the npm package; source: [`connect.ts`](https://github.com/moq-dev/moq/blob/main/js/net/src/connection/connect.ts)):

1. If the browser has WebTransport, it starts a WebTransport session.
2. 500 ms later it also starts a WebSocket. Without WebTransport, it starts
   the WebSocket at once.
3. The first one to connect wins and the other is closed. If WebSocket won,
   the page remembers it and gives QUIC no head start next time.

The dashboard shows the result in two places: the **Transport** badge in the
header (the dashboard's own session) and a badge in the **Player** card (the
player's session; each one races by itself).

**Force WebSocket** reloads the page with `?transport=websocket` (you can
also type it in the URL). The page then removes `window.WebTransport` before
anything connects, so it acts like a browser without WebTransport, and both
sessions use WebSocket. `@moq/net` 0.4.8 can turn the WebSocket fallback off,
but not WebTransport, so this is the way to force it. Click the button again
to go back. With `--cluster` it works the same: every edge serves the
WebSocket on its own port, and a failover to the other edge stays on
WebSocket.

To see the fallback happen on its own, block UDP with the
[`udp-blocked` network profile](network-lab.md#udp-blocked-the-websocket-fallback).

Over WebSocket, everything goes over one TCP connection: a lost packet holds
back all the data behind it (head-of-line blocking). On a clean local
network you will not see a difference. With loss or delay, frames arrive in
bursts. The packet loss stat shows "—", because only WebTransport reports it.
