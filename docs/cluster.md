# Relay cluster (`--cluster`)

`--cluster` shows MoQ working like a CDN. Instead of one relay, the container
runs three:

- an **origin** relay on `--port` (default `4443`). The publisher connects
  here.
- two **edge** relays on `--port`+1 and `--port`+2 (`4444` and `4445`). Each
  edge dials the origin and stays linked to it. Viewers connect to an edge.

```bash
./stream.sh bbb --cluster --dashboard
```

```
publisher -> origin :4443 -> edge 1 :4444 -> viewers
                          -> edge 2 :4445 -> viewers
```

An edge learns about the broadcast from the origin. When the first viewer
subscribes to a track, the edge pulls that track from the origin **once**,
and then sends a copy to each of its viewers. So the origin sends one copy per
edge, however many viewers there are. Every relay works this way, which is
why the same relay can be an origin or an edge.

The link between relays uses moq-relay's own clustering, the `[cluster]`
section of its config (see [Clustering](https://doc.moq.dev/bin/relay/cluster)
in the moq docs). Each edge's config is the origin's config on its own ports,
plus:

```toml
[cluster]
connect = ["http://127.0.0.1:4443/"]
```

`http://` works as it does for `moq --connect`: the edge reads the origin's
self-signed certificate fingerprint from `/certificate.sha256` and then
connects over QUIC. With `--auth`, the edges use the publish token to dial
the origin, and all three relays ask the same auth server, so the viewer
token works on every edge.

With `--dashboard`:

- the player plays from edge 1;
- the **Relay cluster** card shows each relay: state, sessions,
  subscribers, ingress, and egress, and a small topology line. Its charts
  show the origin's egress and the edges' egress together. Add headless
  viewers (they are spread over the edges): the edges' egress grows, the
  origin's stays at one copy per edge;
- **Stop edge 1** stops that relay (it tells its sessions to go away and
  exits). Its headless viewers move to edge 2 after about a second, and so
  does the page's player: this is failover. The origin's egress drops to one
  copy, because only one edge is left. **Start edge 1** brings it back; it
  joins the origin again. Viewers stay where they are until you add more.

All three relays run in one container, on different ports, so this is a
demo of how clustering works, not of real distance or capacity. Not with
`--netem`: the network lab shapes one relay port, and the viewers are on the
edges here.
