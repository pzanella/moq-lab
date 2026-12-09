# moq-lab

[![CI](https://github.com/pzanella/moq-lab/actions/workflows/ci.yml/badge.svg)](https://github.com/pzanella/moq-lab/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

A local sandbox for spinning up MoQ (Media over QUIC) streams: single
rendition or a full ABR ladder, with or without SSAI, CSAI, or SGAI
ad-insertion — no tools needed beyond Podman.

This repo is **self-contained**: it has no dependency on anything outside it
(own `package.json`, own `pnpm-workspace.yaml`, own `assets/`).

## Quick start

1. Install [Podman](https://podman.io/docs/installation) with the official
   installer (not Homebrew). Linux and macOS only; on Windows, use WSL2. See
   [Getting started](docs/getting-started.md#requirements).
2. Put an H.264/AAC MP4 file in `assets/`, for example `assets/bbb.mp4`.
3. Start the stream and its dashboard:

   ```bash
   ./stream.sh bbb --dashboard
   ```

4. Open `http://localhost:8080`. Press `Ctrl+C` to stop.

No local file? Stream from a URL instead:

```bash
./stream.sh --source https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8 --dashboard
```

## Demos

Each demo is one command. Open `http://localhost:8080` after it starts.

| Demo | Command | Docs |
|---|---|---|
| MoQ vs HLS, side by side | `./stream.sh bbb --dashboard --compare-hls` | [compare-hls.md](docs/compare-hls.md) |
| Relay cluster (origin + 2 edges, failover) | `./stream.sh bbb --cluster --dashboard` | [cluster.md](docs/cluster.md) |
| Live from your webcam | `./stream.sh bbb --dashboard`, then **Go live from webcam** | [dashboard.md](docs/dashboard.md#go-live-from-webcam) |
| Live push from OBS or ffmpeg | `./stream.sh --live --dashboard` | [live-ingest.md](docs/live-ingest.md) |
| UDP blocked: the WebSocket fallback | `./stream.sh bbb --dashboard --netem udp-blocked` | [network-lab.md](docs/network-lab.md#udp-blocked-the-websocket-fallback) |
| SGAI ad breaks (needs `assets/ad.mp4`) | `./stream.sh bbb --sgai-mode --dashboard` | [modes/sgai.md](docs/modes/sgai.md) |
| Rewind (DVR) | `./stream.sh bbb --dashboard --dvr` | [dvr.md](docs/dvr.md) |
| Chaos scenarios with a report (50 viewers, edge failover) | `node scenario.mjs stadium` | [scenarios.md](docs/scenarios.md) |

## Features

| Feature | Flag | Docs |
|---|---|---|
| ABR ladder (240p–1080p) | `--abr-ladder` | [Getting started](docs/getting-started.md#run-it) |
| Stream from an MP4, HLS, or DASH URL | `--source URL` | [Stream from a URL](docs/stream-from-url.md) |
| Server-Side Ad Insertion | `--ssai-mode` | [SSAI](docs/modes/ssai.md) |
| SCTE-35 signaling (client-side ads) | `--csai-mode` | [CSAI](docs/modes/csai.md) |
| Event Timeline signaling (server-guided ads) | `--sgai-mode` | [SGAI](docs/modes/sgai.md) |
| Access control with JWT | `--auth`, `--auth-key FILE` | [Access control](docs/access-control.md) |
| Real-time monitoring web UI | `--dashboard` | [Dashboard](docs/dashboard.md) |
| MoQ vs HLS latency | `--compare-hls` | [MoQ vs HLS](docs/compare-hls.md) |
| Bad network profiles | `--netem PROFILE` | [Network lab](docs/network-lab.md) |
| Origin and edge relays, like a CDN | `--cluster` | [Relay cluster](docs/cluster.md) |
| Live ingest over RTMP or SRT | `--live` | [Live ingest](docs/live-ingest.md) |
| Media container (`cmaf` or `legacy`) | `--format F` | [Media formats](docs/media-formats.md) |
| Rewind behind live | `--dvr [SECONDS]` | [Rewind (DVR)](docs/dvr.md) |
| WebSocket fallback, forced from the page | dashboard button | [WebTransport or WebSocket](docs/websocket.md) |
| moq-lite or IETF moq-transport | dashboard button | [Wire protocols](docs/wire-protocols.md) |

`--ssai-mode`, `--csai-mode`, and `--sgai-mode` are mutually exclusive. See
[All flags](docs/flags.md) for every flag and its default.

## Docs

- [Getting started](docs/getting-started.md): requirements, video files, first
  run, stream URL, broadcast names
- [How moq-lab works](docs/architecture.md): project layout and the pieces
- [All flags](docs/flags.md)
- [Stream from a URL](docs/stream-from-url.md)
- Ad modes: [SSAI](docs/modes/ssai.md), [CSAI](docs/modes/csai.md),
  [SGAI](docs/modes/sgai.md)
- [Access control (JWT)](docs/access-control.md)
- [Relay cluster](docs/cluster.md)
- [Live ingest](docs/live-ingest.md)
- [Media formats](docs/media-formats.md)
- [Rewind (DVR)](docs/dvr.md)
- [Relay HTTP API](docs/relay-http-api.md)
- [Dashboard](docs/dashboard.md)
- [WebTransport or WebSocket](docs/websocket.md)
- [Wire protocols](docs/wire-protocols.md)
- [MoQ vs HLS](docs/compare-hls.md)
- [Network lab](docs/network-lab.md)
- [Troubleshooting](docs/troubleshooting.md)

---

## Contributing

Bug reports, ideas, and pull requests are welcome — see
[CONTRIBUTING.md](CONTRIBUTING.md) for how to set up the repo locally, coding
conventions, and what to include in a PR.

---

## Acknowledgments

This sandbox is built entirely on top of
[moq-dev/moq](https://github.com/moq-dev/moq) — the MoQ (Media over QUIC)
relay and publisher/subscriber CLI (`moq-relay`, `moq-cli`, downloaded as
prebuilt binaries in the [Containerfile](Containerfile)) and the JS libraries (`@moq/net`,
`@moq/msf`) `sgai/` depends on. moq-lab doesn't reimplement any of the
protocol itself; it wraps that project in a repeatable Podman sandbox and
adds the SSAI/CSAI/SGAI ad-insertion handling around it.

Versions are pinned deliberately, not left floating — both sides move fast
enough (weekly-ish point releases, occasional breaking changes) that an
unpinned binary download or `npm install` can silently pick up different
behavior on a rebuild. Currently: `moq-cli`/`moq-relay` `0.14.20`/`0.17.19`
([Containerfile](Containerfile)), `@moq/net` `0.4.8`/`@moq/msf` `0.3.1`
([package.json](package.json)). Bump the Rust and JS sides together and
re-test rather than upgrading one at a time — see
[CONTRIBUTING.md](CONTRIBUTING.md).
