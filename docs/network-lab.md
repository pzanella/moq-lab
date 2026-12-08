# Network lab (`--netem`)

`--netem PROFILE` makes the network between the relay and its viewers worse,
with Linux [netem](https://man7.org/linux/man-pages/man8/tc-netem.8.html).
Use it to see how MoQ behaves on a bad network: the dashboard charts show what
happens to RTT, bitrate, jitter, frame rate, and latency.

```bash
./stream.sh bbb --dashboard --netem mobile
```

| Profile | Delay | Loss | Rate |
|---|---|---|---|
| `mobile` | 60 ms ± 20 ms | 0.5% | 8 Mbit/s |
| `lossy` | — | 3% | — |
| `congested` | 40 ms ± 10 ms | 1% | 3 Mbit/s |
| `satellite` | 300 ms ± 20 ms | — | 10 Mbit/s |
| `udp-blocked` | — | 100% of UDP (QUIC) only | — |
| `off` | — | — | — |

With `--dashboard`, the **Network lab** card switches between the profiles
while the stream runs, so you can compare them on the same stream. The
profiles are defined in `lib/netem.mjs`. The dashboard can only pick one of
them by name.

## `udp-blocked`: the WebSocket fallback

`udp-blocked` acts like a network that blocks UDP. It drops every UDP packet
the relay sends from its port (QUIC, so WebTransport), and leaves TCP on the
same port alone (the HTTP API and the WebSocket fallback). The tc filters
are the same as for the other profiles, with one more match on the IP
protocol (17, UDP).

```bash
./stream.sh bbb --dashboard --netem udp-blocked
```

What really happens (seen in Chrome):

- A new session cannot finish its QUIC handshake, because the relay's
  answers never arrive. After the 500 ms head start, the WebSocket connects
  and wins. The **Transport** badge shows WebSocket (TCP).
- A session that is already open over WebTransport, when you switch to
  `udp-blocked` from the dashboard, does not move by itself. It freezes:
  the picture stops and nothing errors. After about 10 seconds QUIC gives up
  (idle timeout), the player and the dashboard reconnect, and they come back
  over WebSocket. Reload the page if you do not want to wait.
- Switching back to another profile does not move a WebSocket session back
  to QUIC. Reload the page for that.

CI starts the stream, switches to `udp-blocked`, and runs
`lib/websocket-check.mjs`: it connects over WebSocket with `@moq/net` (Node
has no WebTransport, so it is WebSocket only), and reads the catalog and one
video frame.

What is shaped:

- Only what the relay sends to its viewers: players, the dashboard page's
  MoQ sessions, and `sgai/debug-subscriber.mjs`. So the delay is one way: the
  RTT goes up by the delay, not by twice the delay.
- Not the ingest pipeline: `moq import` (and, with `--sgai-mode`, the Ad
  Decisioning Publisher) talks to the relay over `localhost` inside the
  container.
- Not the dashboard's own HTTP API: it measures the clock offset between
  your machine and the container, which needs the same delay both ways.

Good to know:

- `stream.sh` gives the container the `NET_ADMIN` capability, but only
  with `--netem`. It is limited to the container's own network.
- With rootless Podman, the viewer traffic reaches the relay on the
  container's loopback interface, so the shaping is set up on `lo` as well
  as on `eth0`.
- With a high delay (for example `satellite`), the browser may connect over
  the WebSocket fallback (TCP) instead of WebTransport: the two race, and
  the slower QUIC handshake can lose. The **Transport** badge shows which
  one is in use.
  Over TCP, frames then arrive in bursts, so the frame rate and the latency
  jump around, and some 1-second ticks show "—".
- On Linux, the host kernel needs the `sch_netem`, `sch_prio`, and `cls_u32`
  modules. Most distributions load them on demand; if `tc` fails, run
  `sudo modprobe -a sch_netem sch_prio cls_u32`.
