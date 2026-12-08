# MoQ vs HLS (`--compare-hls`)

This view shows the main idea of MoQ in a few seconds: the same live stream,
played over MoQ and over HLS, side by side, with the latency of each.

```bash
./stream.sh bbb --dashboard --compare-hls
```

Open `http://localhost:8080`. The **MoQ vs HLS** card takes the place of the
**Player** card. It shows two players, a big latency number under each, and a
line like "HLS is 30× slower, 9.5 s behind MoQ".

How it works:

- `run-stream.sh` starts `moq export hls` from moq-cli. It is a normal MoQ
  subscriber of the relay that serves the broadcast as HLS (fMP4 segments,
  one segment per group, so one per GOP). This is the MoQ -> HLS bridge from
  the [moq docs](https://doc.moq.dev). It listens on the container's
  loopback only.
- The dashboard server forwards `/hls/` to it, so the page loads the HLS
  playlist from its own origin (no CORS setup):
  `http://localhost:8080/hls/bbb.hang/master.m3u8`. You can also open this
  URL in any HLS player.
- The HLS player is [hls.js](https://github.com/video-dev/hls.js) with its
  default settings.

Where the numbers come from:

- **MoQ** is the end-to-end latency from ["Where the numbers come from"](dashboard.md#where-the-numbers-come-from)
  in the dashboard page: from the source to the frame's arrival in this browser. It does
  not include decoding and rendering.
- **HLS** is the time now (corrected for the container's clock) minus the
  wall-clock time of the frame on screen. hls.js reads that time from
  `EXT-X-PROGRAM-DATE-TIME`, which `moq export hls` takes from the same
  catalog clock the MoQ number uses. `startLagMs` is added back the same way.

This is an honest default, not a tuned setup. The HLS side is plain HLS, not
LL-HLS: segments are as long as the source's GOP (about 2.5 s for Big Buck
Bunny in copy mode), a segment is listed only when it is complete, and hls.js
starts 3 target durations behind the live edge. That is why HLS shows about
5 s just after the stream starts (the playlist is still short) and 10-12 s
after that, while MoQ stays around 0.3-0.4 s. A tuned LL-HLS setup (short parts, blocking playlist reloads) can
get to 2-3 s, but that needs a different packager and player settings.

`--compare-hls` needs `--dashboard` and is made for the base stream.
`stream.sh` refuses it with `--ssai-mode`, `--csai-mode`, or `--sgai-mode`.
With `--netem`, only
the MoQ side is shaped: HLS reaches the browser through the dashboard port,
which netem does not touch.
