# All flags

| Flag | Default | Description |
|---|---|---|
| `<name>` | `bbb` | Content file to stream (`assets/<name>.mp4`). With `--source`, only the broadcast name (default `live`) |
| `--source URL` | off | Stream from an MP4, HLS, or DASH URL instead of `assets/<name>.mp4`. Not with `--ssai-mode` |
| `--abr-ladder` | off | Encode a 5-rendition ABR ladder instead of a single stream |
| `--port N` | `4443` | Port for both the QUIC relay and the HTTP API |
| `--ssai-mode` | off | Interleave `assets/ad.mp4` as a recurring, server-stitched ad break |
| `--ad-break-every N` | `30` | Seconds of content between ad breaks. Shared by all three ad modes |
| `--csai-mode` | off | Add a Break Start/Break End SCTE-35 track; no ad video is interleaved |
| `--ad-break-length N` | `6` | CSAI only: seconds between Break Start and Break End |
| `--sgai-mode` | off | Publish content, ad, and Event Timeline signaling as independent broadcasts |
| `--blackout-at N` | off | CSAI or SGAI: fire a one-shot Program Blackout Override N seconds in |
| `--blackout-length N` | `10` | CSAI or SGAI: seconds until the blackout restores |
| `--personalized-ads` | off | SGAI only: template ad upids with a `%token%` placeholder |
| `--auth` | off | Only accept connections with a JWT; a new key is made for this run |
| `--auth-key FILE` | off | Like `--auth`, but sign with the key in `FILE` |
| `--dashboard` | off | Serve the real-time monitoring web UI on `http://localhost:8080` |
| `--dashboard-port N` | `8080` | Like `--dashboard`, on port `N` (must differ from `--port`) |
| `--compare-hls` | off | With `--dashboard`: also serve the stream as HLS and play MoQ and HLS side by side (see [MoQ vs HLS](compare-hls.md)). Not with the ad modes |
| `--netem PROFILE` | off | Shape the network between the relay and its viewers: `mobile`, `lossy`, `congested`, `satellite`, `udp-blocked`, or `off` (see [Network lab](network-lab.md)) |
| `--cluster` | off | Run an origin relay and two edge relays on `--port`+1 and `--port`+2, like a CDN (see [Relay cluster](cluster.md)). Not with `--netem` |
| `--live` | off | No file: wait for a push from OBS or ffmpeg over RTMP or SRT and publish it (see [Live ingest](live-ingest.md)). Broadcast `live.hang` by default. Not with `--source`, `--abr-ladder`, or the ad modes |
| `--rtmp-port N` | `1935` | With `--live`: host port for RTMP |
| `--srt-port N` | `9000` | With `--live`: host port for SRT (UDP) |
| `--format F` | `cmaf` | Container of the media tracks: `cmaf` or `legacy`. `loc` is refused (moq-cli 0.14.20 can't publish it). Base stream only, not with `--live` (see [Media formats](media-formats.md)) |
| `--dvr [SECONDS]` | off (`60` when given alone) | Keep SECONDS of past groups in the relay; the dashboard player can go back with "◀ 10 s" (see [Rewind (DVR)](dvr.md)). Base stream only |

## Environment variables

`stream.sh` also reads two environment variables. A normal run needs neither.

| Variable | Default | What it does |
|---|---|---|
| `MOQ_LAB_IMAGE` | `moq-lab` | The image tag to build and run. Use your own tag to test a change next to a normal run (see CONTRIBUTING.md) |
| `MOQ_LAB_NO_BUILD` | unset | `1`: skip `podman build` and run the `MOQ_LAB_IMAGE` image as it is, for example one loaded with `podman load` in CI |

```bash
MOQ_LAB_IMAGE=moq-lab-dev ./stream.sh --port 14443
MOQ_LAB_IMAGE=moq-lab-dev MOQ_LAB_NO_BUILD=1 ./stream.sh --port 14443
```

From a terminal, `stream.sh` runs the container with `-it`, so `Ctrl+C` stops
it. Without a terminal (CI, a background job, a pipe) it leaves `-it` out, and
podman passes `SIGINT`/`SIGTERM` on to the container: `kill -INT` stops it the
same way.

## npm/pnpm shortcut

```bash
pnpm stream                  # same as: ./stream.sh bbb
```
