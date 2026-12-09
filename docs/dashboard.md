# Dashboard: real-time monitoring

`--dashboard` serves a web page from the same container as the stream. It
shows live transport and media metrics for the broadcast, plus the
container's own logs. It works with every mode and flag.

## Step by step

1. Start any stream with `--dashboard`:

   ```bash
   ./stream.sh bbb --dashboard
   ```

   `stream.sh` prints the address before the container starts:

   ```
   Dashboard: http://localhost:8080 (live once the container is up)
   ```

2. Open `http://localhost:8080` in a browser. Use a Chromium-based browser
   (Chrome, Edge) for the full set of metrics; see "Where the numbers come
   from" below. There is no certificate warning to click through.

3. The status badge goes from **Connecting** to **Waiting for broadcast** to
   **Live** within a few seconds. Metrics start filling in on the next video
   group (about 2 seconds).

4. Press `Ctrl+C` in the terminal to stop the stream. The dashboard stops
   with the container.

Use another port if 8080 is taken:

```bash
./stream.sh bbb --abr-ladder --dashboard-port 9000
```

With `--auth` or `--auth-key`, the dashboard gets the subscribe-only viewer
token from `stream.sh` and uses it for you.

## What you see

- **Header:** the connection state, a **Transport** badge (WebTransport
  (QUIC) or WebSocket (TCP)), and a **Force WebSocket** button. See
  [WebTransport or WebSocket](websocket.md).
- **Player:** the stream, played with
  [`@moq/watch`](https://www.npmjs.com/package/@moq/watch). Audio starts
  muted (browsers block sound until you click); use **Unmute**. With
  `--sgai-mode`, the player also reads the Event Timeline ([SGAI](modes/sgai.md)) and
  acts on it:
  - `Ad Start` gives the ad broadcast (`ns=` in its upid).
  - `Placement Opportunity Start` closes the content subscription and plays
    the ad broadcast.
  - `Placement Opportunity End` closes the ad and subscribes to the content
    again.
  - `Program Blackout Override` covers the picture and shows the alternate
    content's upid (this sandbox has no alternate stream to play).

  The card lists the latest events and shows two switch times: from the
  event to the first frame drawn from the new broadcast. Each switch makes a
  new `<moq-watch>` element, so the time includes the new subscription, the
  first keyframe, and decoding. If you open the page in the middle of an ad
  break, you still get its events: a new subscriber gets the current cycle's
  events from the start.
- **Transport & QUIC:** connection state, RTT, packet loss, jitter, and the
  received bitrate, with charts of bitrate and RTT over the last 2 minutes.
- **Media stream:** resolution, frame rate, end-to-end latency, and codecs,
  with charts of latency and frame rate. On an `--abr-ladder` stream, a
  **Rendition** selector switches which rung the dashboard subscribes to
  (it starts on the highest).
- **Relay:** the relay seen from the inside, for every session, not only
  this page. It shows connected sessions, subscribers, publishers, and the
  relay's egress (media out) and ingress (media in), with a chart of each.
  **Add 10 viewers** starts 10 headless viewers inside the container (up
  to 50), and **Remove viewers** stops them. A headless viewer is a
  `moq ... export fmp4` process that subscribes and drops the media. This
  shows the relay's fan-out: each viewer adds one more copy of the stream
  to the egress, while the ingress stays the same, because the relay pulls
  each track from the publisher only once. Viewers connect on loopback, so
  `--netem` does not shape them.
- **Container logs:** everything `run-stream.sh` and the processes it starts
  print (relay, `moq`, SSAI/CSAI proxies), live. Scroll up to pause,
  **Follow** to resume, and type in **Filter** to show matching lines only.

Every value has a green (**Healthy**), amber (**Warning**), or red
(**Critical**) status. The status is always shown as text too, not only as
a color.

## Where the numbers come from

The page is a real MoQ subscriber: it opens its own WebTransport session to
the relay, as a player would, and measures that session. Nothing is
simulated.

| Metric | Source |
|---|---|
| Connection | The session itself: transport (WebTransport, or the WebSocket fallback) and the negotiated protocol version |
| RTT | The browser's QUIC RTT if it reports one; otherwise the RTT the relay measures and sends over the MoQ `PROBE` stream |
| Packet loss | WebTransport `getStats()`: packets *this browser sent* that QUIC declared lost. Shows "—" when the browser has no `getStats()` |
| Jitter | RFC 3550 inter-arrival jitter over the video frames |
| Bitrate | QUIC bytes received if the browser reports them; otherwise the MoQ payload bytes the page read |
| Resolution, codecs | The broadcast's catalog |
| Frame rate | Video frames received per second. The nominal rate comes from the frame timestamps |
| End-to-end latency | See below |
| Relay card | The relay's internal listener on `127.0.0.1:9101` inside the container (not published): `/sessions` for sessions and their roles, Prometheus `/metrics` for bytes and track subscriptions. `run-stream.sh` turns it on with `[internal]` and `[stats]` in the relay config |

**End-to-end latency** is the time from when a frame was due at the source
until it arrives in the browser. The source is `ffmpeg -re`, which reads the
file at wall-clock pace. A small tap sits just before `moq import`. For SSAI
and CSAI that's the existing proxies; for the base and SGAI pipelines it's
`dashboard/server/ingest-tap.mjs`.

`moq import` does not keep the source's timestamps. It gives the first frame
the time it arrived, and the catalog's `clock` field turns every timestamp
into a wall-clock time. If the first frame arrived late (ffmpeg's muxer
holds back about half a second at the start), every later frame looks early
by the same amount. The tap measures this delay (`startLagMs`) from the
source's pace, and the browser adds it back when it compares each frame's
wall-clock time with its arrival time. The browser also corrects for
the clock difference between your machine and the container: on macOS, the
podman VM's clock can be hundreds of milliseconds off. The figure includes
muxer buffering, `moq import`, the relay, and the network. It does not
include decoding or rendering.

Some patterns are expected:

- The base pipeline sits around 300 ms. ffmpeg's mp4 muxer hands frames over
  in bursts of about half a second.
- An `--abr-ladder` encode that is too heavy for your CPU or podman VM shows
  up as a latency that keeps growing and a frame rate below the nominal one.
  The stream really is falling behind live; the dashboard just makes it
  visible.

## How it fits together

```
browser ──WebTransport (UDP 4443)──▶ moq-relay           (metrics: the page's own MoQ session)
browser ──HTTP (TCP 8080)──────────▶ dashboard/server    (UI, config, logs, ingest clock)

inside the container, when --dashboard is on:
  run-stream.sh output ──tee──▶ /tmp/moq-lab.log ──▶ server ──SSE──▶ log view
  ffmpeg ─▶ tap/proxy ─▶ moq import   (the tap writes /tmp/moq-lab-ingest.json)
  server ──HTTP──▶ moq-relay 127.0.0.1:9101 (/metrics, /sessions) ──▶ Relay card
  server ─▶ moq export × N            (headless viewers, on demand)
```

- `stream.sh --dashboard` passes `MOQ_LAB_DASHBOARD_PORT` (and, with auth,
  `MOQ_LAB_VIEWER_JWT`) into the container and publishes the port.
- When `run-stream.sh` sees that variable, it tees its output to a log file,
  starts `dashboard/server/server.mjs`, and puts the ingest tap in the pipe.
  Without `--dashboard`, none of this runs: the pipeline is exactly what it
  was before.
- The server has no npm dependencies, the same as `ssai/` and `csai/`. It
  serves the built UI and these endpoints: `/api/config`, `/api/time` (for
  the clock correction), `/api/events` (Server-Sent Events with log lines
  and ingest-clock samples), `/api/relay` (the Relay card's numbers), and
  `POST /api/relay/viewers` (`{"count": N}`, starts or stops headless
  viewers), and with `--cluster` `POST /api/relay/edge`
  (`{"edge": 1, "running": false}`, stops or starts an edge relay). The full
  list is at the top of `server.mjs`.

The `Containerfile` builds the UI in its own stage, so Vite, React, and
`node_modules` never reach the runtime image:

```dockerfile
FROM node:24-slim AS dashboard
WORKDIR /dashboard
COPY dashboard/package.json dashboard/pnpm-lock.yaml dashboard/pnpm-workspace.yaml ./
RUN corepack enable && pnpm install --frozen-lockfile
COPY dashboard/ ./
RUN pnpm build

FROM debian:bookworm-slim
# ...
COPY dashboard/server/ /usr/local/bin/dashboard/server/
COPY --from=dashboard /dashboard/dist/ /usr/local/bin/dashboard/dist/
```

The UI is always built into the image. `--dashboard` only decides whether it
is served.

## Working on the UI

Stack: React, Vite, Tailwind CSS, and Chart.js. There is no icon library:
states are text labels and colored dots. To get hot reload against a live
stream, without rebuilding the image:

```bash
./stream.sh bbb --dashboard            # terminal 1: a stream and its dashboard server
cd dashboard
pnpm install                           # once; needs Node.js ^20.19 or >=22.12
pnpm dev                               # terminal 2: http://localhost:5173
```

`pnpm dev` sends `/api` (and `/hls`) requests to the dashboard server on port 8080. Set
`DASHBOARD_API=http://localhost:9000` if you used `--dashboard-port 9000`.
Changes to the UI reach `./stream.sh --dashboard` the next time the image
builds, which `stream.sh` does on every run.

## Go live from webcam

The dashboard has a **Go live from webcam** card in every mode. Click the
button and allow the camera: the page publishes your camera to the relay with
[`@moq/publish`](https://www.npmjs.com/package/@moq/publish) (0.5.6, the
release that works with `@moq/net` 0.4.8) as its own broadcast,
`<name>-webcam.hang`. Next to the camera preview, a `@moq/watch` player plays
that broadcast back through the relay.

`localhost` counts as a secure context, so the browser allows the camera
without HTTPS. Open the dashboard on `localhost` (not on your LAN address), or
the camera is blocked. Only video is sent: the microphone stays off, so there
is no echo and no second permission prompt.

**Capture to screen** is the time from a camera frame being captured to the
same frame drawn by the player: encode, relay, decode, and the player's
buffer. `@moq/publish` stamps each frame with the page's clock, and the player
keeps that timestamp, so on one page no clock correction is needed. On a
laptop it is often well under 100 ms. The camera sensor and the screen add a
few ms that a page can't measure.

Two small details:

- The player uses the relay URL with an extra `?loop=relay` query parameter.
  `<moq-publish>` and `<moq-watch>` share one connection per URL, and on the
  same connection the player would read the frames straight from the page,
  without the relay.
- The player only plays while it is on screen (a `@moq/watch` feature), so
  scroll to the card.

Not with `--auth`: the dashboard only has a subscribe-only token.

## Limitations

- Browsers differ in what WebTransport reports. Packet loss and the
  QUIC-level bitrate need `getStats()`; without it they show "—" or fall back
  to the payload bitrate. The tile says which source it is using. RTT falls
  back to the relay's `PROBE` estimate.
- Each open dashboard tab opens two sessions on the relay: one for the
  measurements and one for the player. With `--sgai-mode` there is a third
  one, for the Event Timeline.

## See also

- [WebTransport or WebSocket](websocket.md)
- [Wire protocols](wire-protocols.md)
- [MoQ vs HLS (`--compare-hls`)](compare-hls.md)
- [Network lab (`--netem`)](network-lab.md)
- [Relay cluster (`--cluster`)](cluster.md)
- [Rewind (DVR) (`--dvr`)](dvr.md)
- [Chaos scenarios (`scenario.mjs`)](scenarios.md)
