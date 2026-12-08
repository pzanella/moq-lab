# Wire protocols

The transport (WebTransport or WebSocket) carries the bytes. On top of it,
client and relay speak a MoQ **wire protocol**. moq-relay 0.17.19, moq-cli
0.14.20 and `@moq/net` 0.4.8 all speak two families:

| Family | What it is | Versions in this sandbox |
| --- | --- | --- |
| **moq-lite** | moq-dev's own protocol: a small subset of MoQ, with its own drafts ([draft-lcurley-moq-lite](https://datatracker.ietf.org/doc/draft-lcurley-moq-lite/), [doc.moq.dev](https://doc.moq.dev/)) | `moq-lite-01` to `moq-lite-06` (`moq-lite-07-wip` only when both sides ask for it) |
| **moq-transport** | The IETF protocol, [draft-ietf-moq-transport](https://datatracker.ietf.org/doc/draft-ietf-moq-transport/) | drafts 14 to 22 (`moq-transport-14` … `moq-transport-22`; draft-22 is not published yet and is wire-identical to draft-21) |

How a version is picked
([`version.rs`](https://github.com/moq-dev/moq/blob/moq-relay-v0.17.19/rs/moq-net/src/version.rs)
for the relay, `connection/connect.js` in the `@moq/net` npm package for
the browser):

1. The client offers one name per version on the handshake: the
   WebTransport `protocols` list (QUIC ALPN), or the WebSocket subprotocol
   list (`qmux-01.moq-lite-06`, …). IETF drafts use short names: `moqt-15`
   to `moqt-22`, and `moq-00` for draft-14.
2. The relay picks one it also speaks. `moq-lite-06` comes first in both
   lists, so that is what you get by default.
3. Older versions (`moql`, `moq-00`) say nothing about the version on the
   handshake. Client and relay then agree in the first SETUP message.
   `@moq/net` always offers moq-lite-02 first there, so a browser never gets
   draft-14.

`Connection.version` in `@moq/net` holds the result (`moq-lite-06`,
`moq-transport-21`), and moq-cli/moq-relay log it as `connected
version=...`. The dashboard shows it in the **Protocol** badge next to
**Transport**, as `moq-lite-06` or `moq-transport-draft-21`.

**Force IETF draft** reloads the page with `?protocol=moq-transport-21`. You
can also type another version in the URL: `moq-lite-03` to `moq-lite-06`
and `moq-transport-15` to `moq-transport-22`. `@moq/net` 0.4.8 has no
option for this, and the player connects by itself, so the page wraps the
browser's `WebTransport`, `WebSocket` and `WebSocketStream` and removes
every other version from the handshake (`dashboard/src/lib/protocol.js`).
Like **Force WebSocket**, it changes every session on the page (monitor,
player, webcam), and both switches work together.

With moq-cli, use `--connect-version` (or `MOQ_CONNECT_VERSION`); moq-relay
has `--listen-version` (`MOQ_LISTEN_VERSION`) to accept only some versions:

```bash
podman exec <container> moq --connect http://127.0.0.1:4443/ \
  --connect-version moq-transport-14 --broadcast bbb.hang fetch catalog.json
```

What works, tested against moq-relay 0.17.19 (CI runs
`lib/protocol-check.mjs` and moq-cli for each one):

- `@moq/net` over WebSocket (Node): moq-lite-06 and moq-transport 15 to 22
  all connect and read the hang catalog and a video frame.
- moq-cli over QUIC: moq-lite-06, moq-transport-14, -17 and -21 read the
  catalog.
- Chrome: the dashboard and the player play with moq-transport-21 over
  WebTransport and moq-transport-17 over WebSocket.
- Not possible: moq-transport-14 from `@moq/net` (see step 3 above).

The hang catalog and media are ordinary tracks, so they work the same on
both families. What changes is the wire format and the control messages,
not what you see.

```bash
node lib/protocol-check.mjs http://localhost:4443/ bbb.hang                    # all versions
node lib/protocol-check.mjs http://localhost:4443/ bbb.hang moq-transport-17   # just one
```
