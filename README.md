# moq-lab

[![CI](https://github.com/pzanella/moq-lab/actions/workflows/ci.yml/badge.svg)](https://github.com/pzanella/moq-lab/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

A local sandbox for spinning up MoQ (Media over QUIC) streams: single
rendition or a full ABR ladder, with or without SSAI, CSAI, or SGAI
ad-insertion — no tools needed beyond Podman.

This repo is **self-contained**: it has no dependency on anything outside it
(own `package.json`, own `pnpm-workspace.yaml`, own `assets/`).

## Contents

1. [Project layout](#project-layout)
2. [How it works](#how-it-works)
3. [Requirements](#1-requirements)
4. [Add your video files](#2-add-your-video-files)
5. [Run it](#3-run-it)
6. [What you get](#4-what-you-get)
7. [SSAI: ad insertion and impression tracking](#5-ssai-ad-insertion-and-impression-tracking)
8. [CSAI: SCTE-35 signaling](#6-csai-scte-35-signaling)
9. [SGAI: Event Timeline signaling](#7-sgai-event-timeline-signaling)
10. [Relay HTTP API](#8-relay-http-api)
11. [Dashboard: real-time monitoring](#9-dashboard-real-time-monitoring)
12. [Troubleshooting](#10-troubleshooting)
13. [Contributing](#contributing)
14. [Acknowledgments](#acknowledgments)

---

## Project layout

```
moq-lab/
├── stream.sh              ← you run this
├── run-stream.sh          ← runs inside the container
├── Containerfile
├── package.json           ← npm deps of sgai/, installed into the image
├── pnpm-workspace.yaml    ← marks this repo as its own pnpm project
├── assets/                ← your local test videos (gitignored)
├── lib/                   ← shared helpers (logger, CLI arg parsing, fMP4 and MPEG-TS parsing, MOQ URLs, --source probing) and the WebSocket and wire protocol checks
├── ssai/                  ← Server-Side Ad Insertion (in-container proxy)
├── csai/                  ← CSAI SCTE-35 signaling (in-container proxy)
├── sgai/                  ← Server-Guided Ad Insertion (in-container publisher, debug subscriber)
├── test/                  ← unit tests for the pure modules (node --test)
└── dashboard/             ← optional monitoring web UI (React + Vite), built into the image
```

`ssai/`, `csai/`, and `sgai/` all run **inside** the Podman image (copied in
by the `Containerfile`). `ssai/` and `csai/` are pure Node with no npm
dependencies. `sgai/` is the only part with external dependencies
(`@moq/net`, `@moq/msf`, `ws`, `zod`, declared in this repo's own
`package.json`): the `Containerfile` installs them in a separate stage, with
`patches/@moq__msf.patch` applied, and copies only the runtime packages into
the image (about 14 MB). You only need Node.js on your host if you want to
run `sgai/debug-subscriber.mjs` (see [section 7](#7-sgai-event-timeline-signaling))
or edit the code (see [CONTRIBUTING.md](CONTRIBUTING.md)).

`dashboard/` is its own pnpm project with its own `package.json`. You never
need to install it yourself: the `Containerfile` builds it in a separate
stage, and only the static output plus a small dependency-free Node server
end up in the image. See [section 9](#9-dashboard-real-time-monitoring).

---

## How it works

- **`Containerfile`** builds an image with `ffmpeg`, `moq` (the `moq-cli`
  publisher/subscriber binary), and `moq-relay` pre-installed — as prebuilt
  Linux binaries downloaded from moq-dev/moq's GitHub releases, not compiled
  from source, so the build is fast.
- **`run-stream.sh`** runs inside the container: it transcodes your video,
  starts the relay, and feeds the stream into `moq` as the publisher.
- **`stream.sh`** is what you actually call. It builds the Podman image and
  starts the container for you.

This sandbox has two independent dimensions, which you combine with flags:

| Dimension | Flag | What it changes |
|---|---|---|
| Rendition ladder | `--abr-ladder` | One stream vs. a 5-rendition ABR ladder (240p–1080p) |
| Ad insertion mode | `--ssai-mode` / `--csai-mode` / `--sgai-mode` | Off by default; the three are mutually exclusive |

That's 2 × 4 (no ad mode, SSAI, CSAI, SGAI) = 8 runnable combinations, all
described below.

The content comes from a file, `assets/<name>.mp4`, or from a URL with
`--source` (an MP4, HLS, or DASH stream; see [Stream from a
URL](#stream-from-a-url-mp4-hls-dash)).

**SSAI** (`--ssai-mode`, Server-Side Ad Insertion) splices real ad video into
the content stream server-side, in a continuous loop, as one already-stitched
track — the client has no visibility into where the ad break is. See [section
5](#5-ssai-ad-insertion-and-impression-tracking).

**CSAI** (`--csai-mode`, client-side ad insertion signaling) leaves the
content stream untouched and adds a real SCTE-35 Break Start/Break End track
alongside it, for a client to subscribe to and act on itself — no server-side
switching. See [section 6](#6-csai-scte-35-signaling).

**SGAI** (`--sgai-mode`, Server-Guided Ad Insertion) is in between: content,
ad, and ad-decisioning signaling are published as three **independent** MoQ
broadcasts, and a subscriber is expected to consume the signaling track to
decide when to switch between the content and ad broadcasts itself — the
server signals the opportunity, but doesn't splice anything. See [section
7](#7-sgai-event-timeline-signaling).

---

## 1. Requirements

- [Podman](https://podman.io/docs/installation) installed — use the official
  installer, not Homebrew: Podman's own docs [advise
  against](https://podman.io/docs/installation#macos) `brew install podman`,
  since Homebrew is community-maintained and they can't guarantee its
  stability. On macOS this needs a `podman machine` — `stream.sh` runs
  `podman machine init`/`start` for you on first use if one isn't ready yet,
  so there's nothing to set up by hand beyond installing Podman itself.
  **Linux and macOS only** — `stream.sh`/`run-stream.sh` are bash scripts, so
  there's no native Windows support; on Windows, run everything inside
  [WSL2](https://learn.microsoft.com/windows/wsl/install), where Podman and
  this repo both behave exactly as they do on Linux (untested by this repo's
  CI, which only runs on Linux).

That's all, for every mode. Node.js, ffmpeg, and the npm packages that
`--sgai-mode` uses are all in the image. Node.js on your host is only needed
to run the optional `sgai/debug-subscriber.mjs` (section 7) or to work on the
code.

---

## 2. Add your video files

Place `.mp4` files in `assets/`:

```
moq-lab/
├── assets/
│   ├── bbb.mp4     ← your content video (any name)
│   └── ad.mp4      ← your ad video (must be named exactly ad.mp4)
├── stream.sh
└── ...
```

**Content video** (`assets/<name>.mp4`): any H.264/AAC MP4. You pass `<name>`
on the command line. The file is mounted read-only inside the container.

**Ad video** (`assets/ad.mp4`): only needed for `--ssai-mode` and
`--sgai-mode`. The name is fixed — it must be `ad.mp4`. The server normalises
its resolution, frame rate, and sample rate automatically to match the
content, so the source file can have different encoding parameters.

`assets/*.mp4` is gitignored (see `assets/.gitignore`), so your videos stay
local.

No local file? You can also stream straight from a URL — an MP4, HLS, or DASH
stream. See [Stream from a URL](#stream-from-a-url-mp4-hls-dash).

---

## 3. Run it

All commands below are run from the repo root.

### Basic stream (no ads)

```bash
# Default: uses assets/bbb.mp4, single rendition, port 4443
./stream.sh bbb

# Different content file (assets/<name>.mp4)
./stream.sh tos

# 5-rendition ABR ladder (240p / 360p / 480p / 720p / 1080p)
./stream.sh bbb --abr-ladder

# Custom port
./stream.sh bbb --port 4444
```

### Stream from a URL (MP4, HLS, DASH)

Instead of a file in `assets/`, pass `--source URL` to publish an existing
stream over MoQ. The URL can point to:

- an **MP4** file over HTTP(S),
- an **HLS** playlist (`.m3u8`), on demand or live,
- a **DASH** manifest (`.mpd`), on demand or live.

```bash
# HLS (the broadcast is called live.hang)
./stream.sh --source https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8

# DASH, with your own broadcast name (bbb.hang)
./stream.sh bbb --source https://dash.akamaized.net/akamai/bbb_30fps/bbb_30fps.mpd

# An MP4 file, as a 5-rendition ABR ladder
./stream.sh trailer --source https://media.w3.org/2010/05/sintel/trailer.mp4 --abr-ladder
```

With `--source`, `<name>` only names the broadcast (`<name>.hang`). It
defaults to `live`. No file in `assets/` is needed.

How it works:

- Before the relay starts, the container reads the URL with `ffprobe`
  (`lib/probe-source.mjs`). If the URL can't be read, or has no video and
  audio, the run stops with the reason:

  ```
  cannot read the source: https://example.com/live.m3u8: Server returned 404 Not Found
  ```

- HLS and DASH streams often have several variants (a ladder). Only one is
  published: the one with the **highest resolution**, with its own audio
  track. ffmpeg only downloads that variant. Add `--abr-ladder` to make the
  usual 5 renditions from it.
- **H.264 video with AAC audio is copied as-is.** Anything else (for example
  HEVC or AC-3) is re-encoded to H.264/AAC, so every browser can play it.
- The startup log shows what was picked:

  ```
  Source: hls (on demand, 634.6s); video stream #9 (h264), audio stream #8 (aac)
  ```

- **The source plays once.** A live stream goes on until you press `Ctrl+C`.
  An on-demand stream (MP4, HLS, or DASH VOD) ends the run when it ends
  (`Source ended.`) — unlike a local file, it isn't looped.
- Only `http://` and `https://` URLs are accepted, and ffmpeg may only use
  network protocols (`http`, `https`, `tcp`, `tls`, `crypto` for AES-128
  HLS). A playlist can't make it read a local file. If a request to the
  source gets no answer for 15 seconds, the run ends.

`--source` works with `--abr-ladder`, `--csai-mode`, `--sgai-mode`, `--auth`,
and `--dashboard`. It doesn't work with `--ssai-mode`: SSAI cuts the content
into parts at fixed times, which needs a local file.

### SSAI: Server-Side Ad Insertion

Requires `assets/ad.mp4` to exist.

```bash
# SSAI with default settings (ad break every 30 seconds)
./stream.sh bbb --ssai-mode

# Custom ad break interval (e.g. every 60 seconds)
./stream.sh bbb --ssai-mode --ad-break-every 60

# SSAI + ABR ladder
./stream.sh bbb --ssai-mode --abr-ladder

# SSAI + ABR ladder + custom port
./stream.sh bbb --ssai-mode --abr-ladder --port 4444 --ad-break-every 45
```

### CSAI: SCTE-35 signaling

No `assets/ad.mp4` needed — no ad video is interleaved. The content stream
plays continuously (single rendition or `--abr-ladder`); a SCTE-35 Break
Start/Break End track is added alongside it for a client to subscribe to and
act on. See [section 6](#6-csai-scte-35-signaling) for details.

```bash
# CSAI with default settings (a break every 30s, 6s between Start and End)
./stream.sh bbb --csai-mode

# Custom cadence: a break every 60s, lasting 10s
./stream.sh bbb --csai-mode --ad-break-every 60 --ad-break-length 10

# CSAI + ABR ladder
./stream.sh bbb --csai-mode --abr-ladder
```

### SGAI: Event Timeline signaling

Requires `assets/ad.mp4` to exist. Everything runs in the container — see
[section 7](#7-sgai-event-timeline-signaling) for details.

```bash
# SGAI with default settings (a break every 30s; ad break length is
# assets/ad.mp4's own duration, auto-detected)
./stream.sh bbb --sgai-mode

# Custom cadence
./stream.sh bbb --sgai-mode --ad-break-every 60

# SGAI + ABR ladder
./stream.sh bbb --sgai-mode --abr-ladder
```

To test a different ad break length, use a different `assets/ad.mp4` — SGAI
always uses the file's real duration (see [section
7](#7-sgai-event-timeline-signaling)).

`--ssai-mode`, `--csai-mode`, and `--sgai-mode` are mutually exclusive — each
uses a different pipeline.

### Access control (JWT)

By default the stream is public: anyone who can reach the port can watch it,
and also publish to the relay. Add `--auth` or `--auth-key FILE` to accept
only connections that carry a valid [JWT](https://jwt.io/introduction). Both
work with every mode above.

```bash
# A new signing key for this run only. Old tokens stop working on the next run.
./stream.sh bbb --auth

# Your own signing key, so the tokens you give out stay valid across runs.
# Create the key once (the moq-lab image exists after the first ./stream.sh run):
podman run --rm --entrypoint moq moq-lab auth generate --out - > my-key.jwk
./stream.sh bbb --auth-key my-key.jwk
```

At startup, `stream.sh` prints a viewer token and the relay URL with the
token already in it:

```
Auth enabled: the relay only accepts connections with a valid JWT.
Viewer token (subscribe only, valid for 24 hours):
  eyJ0eXAiOiJKV1Qi...
Relay URL for the player: https://localhost:4443/?jwt=eyJ0eXAiOiJKV1Qi...
```

How it works:

- The relay checks every connection, and every call to its HTTP API
  (section 8). The relay does not read the token itself: inside the
  container, `moq auth serve` checks it against the signing key and tells
  the relay what the token allows. A request without a token, or with a
  token signed by another key, is refused (HTTP `401`).
- The viewer token can only **subscribe**. It cannot publish.
- `stream.sh` also signs a publish token for its own publishers (the content
  stream, the ads, and the SGAI signaling). You don't need to do anything for
  these.
- The key and tokens are made with the `moq auth` command inside the Podman
  image, so you don't need any other tool on your machine.

Keep `my-key.jwk` private: anyone who has it can sign their own tokens. To
make more viewer tokens with your key (for example, with a different expiry
time), use `moq auth sign`. `'**'` means every broadcast:

```bash
podman run --rm -i --entrypoint moq moq-lab auth sign --key - --subscribe '**' \
  --expires "$(( $(date +%s) + 3600 ))" < my-key.jwk
```

### Relay cluster (`--cluster`)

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

### Live ingest (`--live`)

`--live` needs no video file. The container waits for a live stream that you
push from OBS or ffmpeg, and publishes it to the relay as it arrives. Film
yourself and watch it come back through MoQ in real time.

```bash
./stream.sh --live --dashboard                           # broadcast live.hang
./stream.sh studio --live --rtmp-port 1936 --srt-port 9001   # broadcast studio.hang
```

It listens on two protocols. Both publish the same broadcast, so push with one
at a time:

| Protocol | URL to push to | Container format |
|---|---|---|
| RTMP | `rtmp://localhost:1935/live` (any stream key) | FLV, H.264 + AAC |
| SRT | `srt://localhost:9000?streamid=live` (any stream id, but one is needed) | MPEG-TS, H.264 + AAC |

No ffmpeg runs in the container for this. moq-cli 0.14.20 has its own RTMP and
SRT listeners ([RTMP](https://doc.moq.dev/bin/rtmp),
[SRT](https://doc.moq.dev/bin/srt) in the moq docs), so the container runs:

```bash
moq --connect http://127.0.0.1:4443/ --broadcast live.hang import rtmp --listen '[::]:1935'
moq --connect http://127.0.0.1:4443/ --broadcast live.hang import srt --listen '[::]:9000'
```

A listener announces the broadcast when a push connects, and ends it when the
push stops. The player then waits for the next push. The listeners have no
auth of their own (moq-cli does not check the stream key), so anyone who can
reach the port can publish. That is fine on your own machine.

**OBS settings** (Settings > Stream and Settings > Output, Advanced mode):

- Service: **Custom**. Server: `rtmp://localhost:1935/live`. Stream key:
  anything, for example `test`. For SRT, put
  `srt://localhost:9000?streamid=live` in Server and leave the key empty.
- Encoder: **x264** or a hardware **H.264** encoder. Audio: **AAC**.
- Keyframe interval: **1 s** (or 2 s). Each MoQ group starts at a keyframe,
  and a new viewer starts at the next one, so a short interval means a fast
  start. `0` (auto) can mean 8 s or more.
- For the lowest latency: Rate control CBR, x264 preset `veryfast`, tune
  `zerolatency`, and no B-frames (profile `baseline`, or `bframes=0`).

**ffmpeg** (a test pattern; use `-f avfoundation -i 0` on macOS or
`-f v4l2 -i /dev/video0` on Linux for a real camera):

```bash
# RTMP
ffmpeg -re -f lavfi -i testsrc=size=1280x720:rate=30 -f lavfi -i sine \
  -c:v libx264 -preset veryfast -tune zerolatency -g 30 -pix_fmt yuv420p -c:a aac \
  -f flv rtmp://localhost:1935/live/test

# SRT (your ffmpeg needs libsrt: check with `ffmpeg -protocols | grep srt`)
ffmpeg -re -f lavfi -i testsrc=size=1280x720:rate=30 -f lavfi -i sine \
  -c:v libx264 -preset veryfast -tune zerolatency -g 30 -pix_fmt yuv420p -c:a aac \
  -f mpegts 'srt://localhost:9000?streamid=live'
```

With `--dashboard`, a **Live ingest** card shows these URLs. The dashboard's
end-to-end latency stays empty in this mode: it needs the ingest clock of the
file pipeline, and here no process in the container sees the media before
`moq`. Not with `--source`, `--abr-ladder`, or the ad modes. The other flags
are not refused, but CI only tests `--live` alone.

### Media formats (`--format`)

Every MoQ broadcast here has a **catalog** (the list of tracks) and puts each
media frame in a **container**. The catalog says which container each track
uses (`container.kind` in hang's `catalog.json`, `packaging` in MSF). There
are three containers:

| Container | What a frame is | Spec | This sandbox |
|---|---|---|---|
| `legacy` | a timestamp + the raw codec data. The smallest. | hang, moq-dev's own format ([draft-lcurley-moq-hang](https://doc.moq.dev/concept/hang)), not an IETF draft | `--format legacy` |
| `cmaf` | a CMAF fragment (`moof` + `mdat`), like HLS/DASH segments | [draft-ietf-moq-cmsf](https://datatracker.ietf.org/doc/draft-ietf-moq-cmsf/) (CMAF packaging for MSF) | `--format cmaf`, the default |
| `loc` | a few properties + the raw codec data | [draft-ietf-moq-loc](https://datatracker.ietf.org/doc/draft-ietf-moq-loc/), the packaging of [draft-ietf-moq-msf](https://datatracker.ietf.org/doc/draft-ietf-moq-msf/) | not supported |

```bash
./stream.sh bbb                           # cmaf (the default)
./stream.sh bbb --format legacy           # legacy
./stream.sh bbb --format legacy --abr-ladder
```

How it works with moq-cli 0.14.20:

- `moq import` has **no flag** for the container. It picks it from its
  input: fMP4 into `moq import fmp4` gives `cmaf`, MPEG-TS into `moq import
  ts` gives `legacy`. So `--format` changes what ffmpeg writes and which
  `moq import` reads it.
- `--format cmaf` is what this sandbox always published, so the default
  stream did not change.
- `--format loc` stops with an error: no `moq import` input writes LOC. In
  moq-dev's tools, only the GStreamer plugin can (`container=loc`).
- Every format also gets an **MSF catalog**: `moq import` always publishes
  the same catalog twice, as hang (`catalog.json`) and as MSF draft-01
  (`catalog`). MSF's `packaging` is `cmaf` or `legacy` (`legacy` is
  moq-dev's own value; the MSF draft only defines `loc` and `cmaf`).
- The dashboard player (`@moq/watch` 0.6.6) plays all three containers.
  The dashboard reads the container from the catalog and shows it in the
  header (**Format**) and in the **Media stream** card. A container that
  `@moq/watch` can't play is shown in red, not hidden.
- `--format` only works with the base stream: the ad modes each need one
  input (SSAI and SGAI use fMP4, CSAI uses MPEG-TS for its SCTE-35 track,
  so CSAI is always `legacy`). `--live` refuses it too: moq-cli's RTMP and
  SRT listeners pick the container themselves, and both write `legacy`.
  `--abr-ladder`, `--dashboard`, and
  `--compare-hls` are tested with both formats. `--source` feeds the same
  ffmpeg command. `--auth`, `--netem`, and `--cluster` only touch the relay,
  which never reads the container.

Check it with the [relay HTTP API](#8-relay-http-api):

```bash
curl -s http://localhost:4443/fetch/bbb.hang/catalog.json | jq '.video.renditions[].container.kind'
curl -s http://localhost:4443/fetch/bbb.hang/catalog | jq '.tracks[].packaging'
```

### Rewind (DVR) (`--dvr`)

MoQ has two ways to read a track. A **SUBSCRIBE** follows the live edge: the
relay sends each new group as it arrives. A **FETCH** asks for one group by
its number, also an old one, as long as the relay still has it. `--dvr`
makes the relay keep more of the past, so you can see both:

```bash
./stream.sh bbb --dashboard --dvr        # keep 60 s of past groups
./stream.sh bbb --dashboard --dvr 120    # keep 120 s
```

In the dashboard, the player card gets a **Rewind** panel:

- **◀ 10 s** plays 10 s further behind live (up to the window minus 5 s),
  **Live** goes back to the live edge, and **Behind live** shows how far
  behind the picture really is. The player subscribes again with a longer
  delay (`<moq-watch delay="10000ms">`). `@moq/watch` 0.6.6 uses that delay
  as the max age of its subscription, so the relay first sends the past groups
  it still has, and playback starts right away from an older group.
- **Fetch a past group** gets the group 5 groups before the live one with a
  FETCH, over the relay's HTTP API (`/fetch/<broadcast>/<track>?group=N`),
  and shows its number, size, time, and when. A `404` means the relay no
  longer has it.

You can also fetch a group yourself (groups count from 0, one per keyframe
interval):

```bash
curl -s -o /dev/null -w '%{http_code} %{size_download}\n' \
  'http://localhost:4443/fetch/bbb.hang/0.m4s?group=3'
```

How it works (moq-cli 0.14.20, moq-relay 0.17.19). Two settings decide how long
a past group stays, and `--dvr N` sets both to N seconds:

- [`moq import --max-age`](https://github.com/moq-dev/moq/blob/moq-cli-v0.14.20/rs/moq-cli/src/args.rs):
  the retention the publisher declares on its media tracks, in media time.
  The default is hang's 30 s.
- the relay's [`[cache] duration`](https://github.com/moq-dev/moq/blob/moq-relay-v0.17.19/rs/moq-relay/src/cache.rs):
  a wall-clock limit. A group that nobody read or wrote for that long is
  dropped, whatever the track asks. The default is also 30 s.

The relay only caches the tracks someone subscribes to. So with `--dvr`, the
container also runs one headless subscriber (`moq export fmp4`) for the whole
run. Without it, a FETCH with no viewer goes back to the publisher, which
keeps its own groups for 30 s only.

Limits:

- Without `--dvr`, the relay already keeps about 30 s, so a short rewind
  also works there. `--dvr` is for more than that.
- Each rewind or **Live** click starts a new player session: the picture
  stops for a moment. `@moq/watch` can't seek inside a running subscription.
- The window is a maximum, not a promise: a group can drop out earlier if the
  relay runs out of memory (`[cache] capacity`, not set here).
- Base stream (also with `--live`) only, not with the ad modes. With
  `--cluster`, the headless subscriber reads from the origin; the edges keep
  only what their own viewers read.

### All flags at a glance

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
| `--compare-hls` | off | With `--dashboard`: also serve the stream as HLS and play MoQ and HLS side by side (see [MoQ vs HLS](#moq-vs-hls---compare-hls)). Not with the ad modes |
| `--netem PROFILE` | off | Shape the network between the relay and its viewers: `mobile`, `lossy`, `congested`, `satellite`, `udp-blocked`, or `off` (see [Network lab](#network-lab---netem)) |
| `--cluster` | off | Run an origin relay and two edge relays on `--port`+1 and `--port`+2, like a CDN (see [Relay cluster](#relay-cluster---cluster)). Not with `--netem` |
| `--live` | off | No file: wait for a push from OBS or ffmpeg over RTMP or SRT and publish it (see [Live ingest](#live-ingest---live)). Broadcast `live.hang` by default. Not with `--source`, `--abr-ladder`, or the ad modes |
| `--rtmp-port N` | `1935` | With `--live`: host port for RTMP |
| `--srt-port N` | `9000` | With `--live`: host port for SRT (UDP) |
| `--format F` | `cmaf` | Container of the media tracks: `cmaf` or `legacy`. `loc` is refused (moq-cli 0.14.20 can't publish it). Base stream only, not with `--live` (see [Media formats](#media-formats---format)) |
| `--dvr [SECONDS]` | off (`60` when given alone) | Keep SECONDS of past groups in the relay; the dashboard player can go back with "◀ 10 s" (see [Rewind (DVR)](#rewind-dvr---dvr)). Base stream only |

### npm/pnpm shortcut

```bash
pnpm stream                  # same as: ./stream.sh bbb
```

---

## 4. What you get

### Stream URL

```
https://localhost:4443
```

The relay uses a self-signed TLS certificate (generated at startup). Your
browser will warn about it; accept it once and the player will work.

With `--auth` or `--auth-key`, use the URL that `stream.sh` prints instead.
It has the viewer token in it: `https://localhost:4443/?jwt=<token>` (see
[Access control](#access-control-jwt)).

### Broadcast names

| Mode | Broadcast name(s) |
|---|---|
| Single rendition | `<name>.hang` |
| `--abr-ladder` | `<name>.multi.hang` |
| `--sgai-mode`, additionally | `<name>-events` (signaling), `<name>-ad-N.hang` (one per ad break, N incrementing) |
| `--live` | `<name>.hang`, `live.hang` without a name; only while a push is connected |
| Dashboard **Go live from webcam** | `<name>-webcam.hang`, only while the webcam is on |

Point the player's `moq` config at the URL and broadcast name:

```javascript
moq: {
    url: "https://localhost:4443",
    namespace: "bbb.hang",
    // ... other player settings
}
```

Press `Ctrl+C` to stop the stream.

---

## 5. SSAI: ad insertion and impression tracking

**Architecture note — shared/linear, not per-session.** This sandbox's SSAI
splices one ad break into one continuously-looping stream, shared by every
viewer who subscribes to the broadcast — the same model as a linear TV
channel's server-side ad insertion. Every viewer sees the same ad at the
same point, and there is no per-viewer ad selection. This is *not* the
"per-session" model most production SSAI (Yospace, FreeWheel/GAM DAI-style)
uses today, where each viewer session gets its own manifest/stream stitched
with ads selected for that specific viewer (targeting, frequency capping,
personalized creative). Trade-offs:

| | Shared/linear (this repo) | Per-session (industry standard) |
|---|---|---|
| Ad selection | One ad for all viewers | Selected per viewer/session |
| Server cost | One encode/stitch, fans out to N viewers | One stitched output per session |
| Targeting, frequency capping | Not possible | Core use case |
| Complexity | Low — matches this sandbox's scope | Requires per-session ad decisioning + stitching at scale |

Extending this to per-session SSAI is a real architectural change (session
state, per-viewer stitching or manifest manipulation), not a flag — it's not
implemented here. SGAI's `--personalized-ads`/`%token%` mechanism (section 7)
addresses personalization for the *signaling* path, not for SSAI's spliced
stream.

When you pass `--ssai-mode`, the pipeline works like this:

```
ffmpeg (concat filter) → ssai/impression-tracker.mjs → moq import fmp4 → relay → player
```

**What ffmpeg does**: it builds a loop of content segments interleaved with
the normalised ad. Each cycle looks like:

```
[content segment — N seconds] [ad video — auto-detected duration]
```

The cycle repeats continuously. The ad duration is read automatically from
the ad file with `ffprobe` — you do not need to pass it manually.

**What the impression tracker does**: `ssai/impression-tracker.mjs` is a
transparent byte-stream proxy. Every byte that comes from `ffmpeg` is passed
unchanged to `moq`. At the same time, the proxy reads the fMP4 box structure
from the stream and watches the video timestamps (`tfdt` values inside
`moof` boxes). When a timestamp crosses a quartile threshold within the ad
segment, the proxy logs it to `stderr`:

```
[SSAI] 2026-06-23T10:00:00.000Z adBreakEvery=30 adBreakLength=28.421
[SSAI] 2026-06-23T10:00:30.012Z break=0 | start            |  0% | streamSecs=30.000
[SSAI] 2026-06-23T10:00:37.112Z break=0 | first_quartile   | 25% | streamSecs=37.105
[SSAI] 2026-06-23T10:00:44.212Z break=0 | midpoint         | 50% | streamSecs=44.210
[SSAI] 2026-06-23T10:00:51.312Z break=0 | third_quartile   | 75% | streamSecs=51.315
[SSAI] 2026-06-23T10:00:58.421Z break=0 | complete         | 100% | nominalSecs=58.421
```

No HTTP requests are made. No timers are used. The timing comes entirely from
the fMP4 stream PTS, so it is accurate to the frame. This logging is local to
the sandbox for debugging — it is not delivered to the client over any MoQ
track. The client receives a single, already-stitched stream and has no
visibility into where the ad break is; that is the defining trait of SSAI.

**Note on timing**: the proxy fires events when the frame data enters the
publishing pipeline. Because the player buffers a few seconds of video, the
viewer will see each event a short time after it is logged. This is expected
for server-side tracking.

**Current limitation — slow startup**: the concat filtergraph opens up to
`N_CYCLES × 2` (up to 40) separate `ffmpeg` inputs upfront — a content segment
and the ad, per cycle — each doing its own accurate seek (`-ss`) into the same
source file. Building and seeking into all of them before the first frame
reaches the encoder measurably takes on the order of ~15 seconds on ordinary
hardware, independent of `--abr-ladder` (measured nearly identical with and
without it). Once running, timing is frame-accurate with no ongoing drift —
the delay is a one-time startup cost, not a precision problem — but it means
the first ad break lands ~15s later in wall-clock time than
`--ad-break-every`'s value would suggest if you're timing from when you ran
`stream.sh` rather than from the first frame the player receives. Fixing this
properly needs a different input architecture (e.g. one continuous input with
`trim`/`atrim` instead of N separately-seeked inputs) and hasn't been done yet.

---

## 6. CSAI: SCTE-35 signaling

When you pass `--csai-mode`, the pipeline works like this:

```
ffmpeg (remux to MPEG-TS) → csai/ts-injector.mjs → moq import ts → relay → player
```

**Why MPEG-TS**: `moq import ts` demuxes an incoming MPEG-TS stream and
auto-generates a catalog with a `video`/`audio` section (same as the fmp4
pipeline) plus an `mpegts.tracks` section describing every PID it saw. Any PID
it can't decode as a known audio/video codec — like a private SCTE-35
stream — is exposed as an opaque `"verbatim"` track instead of being dropped.
This is the same mechanism a real SCTE-35-aware backend uses, so the catalog
shape here matches production:

```json
"mpegts": {
  "tracks": {
    "0.avc3": { "pid": 256 },
    "0.aac": { "pid": 257 },
    "0.ts": {
      "pid": 496,
      "descriptors": [{ "tag": 5, "data": "Q1VFSQ==" }],
      "verbatim": { "streamType": 6, "framing": "pes", "streamId": 252 }
    }
  }
}
```

`"0.ts"` is the SCTE-35 track — `streamId: 252` (`0xFC`) is the PES stream ID
SCTE-35 reserves for `splice_info_section`s, and the `descriptors` entry is the
standard `CUEI` registration descriptor (base64 for `"CUEI"`) that marks the
PID as SCTE-35 in the PMT. A client subscribes to that track name directly —
there is no separate broadcast or side channel. `--abr-ladder` works the same
way here as everywhere else: the extra video renditions and the SCTE-35 track
all live in the same catalog.

**What ts-injector.mjs does**: like `ssai/impression-tracker.mjs`, it's a
transparent byte-stream proxy sitting between `ffmpeg` and `moq`. Every TS
packet is passed through unchanged, except:

- The PMT, which it rewrites (once per repetition, recomputing the CRC) to add
  the SCTE-35 elementary stream on a synthesized free PID.
- On a schedule driven by the video elementary stream's own PES decode
  timestamps (`--ad-break-every` / `--ad-break-length`, read against the
  video PID's DTS — falling back to PTS for frames without B-reordering, same
  idea as `ssai/impression-tracker.mjs`'s `tfdt` reads), it splices in a real,
  CRC-valid SCTE-35 `splice_info_section` — a `time_signal` command with a
  `segmentation_descriptor` for Break Start (`0x22`) or Break End (`0x23`) —
  wrapped in a PES packet, on that PID. The descriptor signals
  `segmentation_duration` (`--ad-break-length`) on both cues, so a subscriber
  acting only on Break Start already knows the avail's length. The encoder
  lives in `csai/scte35.mjs`. Because this reads real timestamps rather than
  the wall clock, cues stay accurate even if `ffmpeg` falls behind real-time
  under load (e.g. a heavy `--abr-ladder` encode).
- Optionally (`--blackout-at`), a one-shot Program Blackout Override (`0x18`)
  cue — see "Regional blackout" below.
- A `splice_null()` heartbeat on the SCTE-35 PID every 2 seconds, starting
  immediately at stream start (not just when a real cue fires). `moq import
  ts` builds its catalog from the PIDs it has actually seen traffic on, so
  without a heartbeat the PID stays absent from the catalog until the first
  real Break Start/End — which can be well after a player has already
  fetched a catalog that doesn't mention it, leaving the track
  undiscoverable for the rest of that session.

```
[CSAI] 2026-07-15T14:03:44.722Z Break Start (event_id=0x3e8, pts=2702250, pid=496)
[CSAI] 2026-07-15T14:03:47.722Z Break End (event_id=0x3e8, pts=3242250, pid=496)
```

You can inspect the raw SCTE-35 track directly over HTTP:

```bash
# raw SCTE-35 bytes as they arrive on the wire
curl -s http://localhost:4443/fetch/bbb.hang/0.ts | xxd
```

### Regional blackout

`--blackout-at N` (CSAI or SGAI) fires a one-shot **Program Blackout
Override** cue `N` seconds into the run, followed `--blackout-length` seconds
later (default `10`) by a restore cue. In CSAI this is the same
`segmentation_type_id: 0x18` descriptor as SGAI's Event Timeline record (section
7's "Regional blackout") — same delivery/blackout flags
(`no_regional_blackout_flag`/`web_delivery_allowed_flag`/`archive_allowed_flag`/`device_restrictions`)
and the same alternate-content URI carried as a `0x0F`-typed
`segmentation_upid` — but encoded as a real, CRC-valid `splice_info_section`
on the SCTE-35 PID (`csai/scte35.mjs`'s `buildProgramBlackoutOverrideSection`)
instead of published as JSON. There's no separate signaling broadcast to
subscribe to: a real affiliate headend already parsing the Break Start/End
track for splice points sees the same `0x18` type ID show up in-band and
switches to alternate content on the first cue, back to the normal feed on
the second.

```bash
./stream.sh bbb --csai-mode --blackout-at 20 --blackout-length 10
```

```
[CSAI] 2026-07-15T14:03:49.011Z Program Blackout Override -- ENFORCE (event_id=0x1388, pts=1802250, alt=moqt://localhost?ns=blackout-alt-content.hang, pid=496)
[CSAI] 2026-07-15T14:03:59.014Z Program Blackout Override -- RESTORE (event_id=0x1388, pts=2702475, pid=496)
```

### MoQ-native CSAI (architectural idea, not implemented)

Everything above still round-trips SCTE-35 through the same binary
`splice_info_section` encoding a legacy MPEG-TS/broadcast pipeline expects —
that's the point of CSAI (section 6's whole premise is decisioning happens
client-side, but the *signal* stays in the format an existing SCTE-35-aware
client already parses). A MoQ-native variant of CSAI is a different idea,
not built here: reuse SGAI's transport — the same `org.scte.scte35.v1` JSON
Event Timeline track, `@moq/msf` catalog, and Media Timeline
(section 7) — but leave the ad-break/blackout *decision* to the client
instead of an affiliate headend acting on it server-side. That would collapse
CSAI and SGAI into one signaling transport differing only in who
decides (client vs. server-guided), at the cost of losing CSAI's actual
purpose here: exercising the legacy binary SCTE-35 path end to end. Noted as
a possible future direction, not a gap in the current sandbox.

### A note on SCTE 35-2

Everything in this repo (CSAI's binary encoder, SGAI's `org.scte.scte35.v1`
JSON records) implements **SCTE 35-1** ("Legacy Splice-Based and Time-Based
Signaling", the April 2026 renumbering of the original SCTE-35). SCTE has
since published **SCTE 35-2** ("Event-Based Signaling"), a
`EventDescriptor`/PTP-based-`TimeDescriptor` model positioned as SCTE 35-1's
replacement rather than a companion spec. It isn't implemented here: the spec
sits behind SCTE's member paywall, so there's no bit-level definition to
conform to. Noted as a known gap, not a decision — worth revisiting if the
spec becomes accessible.

---

## 7. SGAI: Event Timeline signaling

`--ssai-mode` (section 5) *splices* the ad into the content's media stream —
server-side, one track. `--sgai-mode` is a different mode that instead
publishes content, ad, and ad-decisioning signaling as three **independent**
MoQ broadcasts: content plays unmodified and continuously, the ad is
published only on demand for the duration of each break, and a signaling
track carries `org.scte.scte35.v1`-shaped Event Timeline records for a
subscriber to act on — no server-side splicing, no MPEG-TS/SCTE-35 binary
encoding (contrast with CSAI, section 6): the records are already
decoded JSON.

This is the only mode with npm dependencies — declared in this repo's own
`package.json` (see "Project layout" above). The `Containerfile` installs
them into the image, so there is nothing to install on your host.

### What runs where

Everything runs in the same container as always, started by `run-stream.sh`:

- **Content**: published continuously to `<name>.hang` / `<name>.multi.hang`,
  exactly like the base pipeline. The ad is *not* published continuously —
  only the ad file is normalized to the content's profile and left on disk
  (`/tmp/ad_normalized.mp4`) for the Ad Decisioning Publisher below to
  trigger on demand.
- **Signaling**: once the ad file is ready, `run-stream.sh` starts
  `sgai/ad-decisioning-publisher.mjs` in the background. Its log goes to the
  same output as the rest of the container, so you see it in your terminal
  and, with `--dashboard`, in the dashboard's log view. It
  connects to the relay as a third, independent MoQ publisher and emits
  `org.scte.scte35.v1`-shaped Event Timeline JSON records (built by
  `sgai/event-timeline.mjs`) on a broadcast named `<name>-events`, on a
  `--ad-break-every`-cadence schedule (ad break length is always the real
  duration of `assets/ad.mp4` — to test a different length, use a different
  ad file) — the ad-break schedule itself does not parse media timestamps
  (the Media Timeline below is a separate concern that does). The
  broadcast's `catalog` track is a real `@moq/msf` (draft-ietf-moq-msf-01)
  catalog with three tracks: `events` (`packaging: "eventtimeline"`),
  `mediatime` (`packaging: "mediatimeline"`, see below) and `creatives`
  (`packaging: "eventtimeline"`, see "Ad creative signaling" below) — not
  hand-rolled JSON. `events` declares `depends: ["mediatime"]`, a real co-published track.
  At the start of every ad break, this same script also starts a fresh,
  single-shot `ffmpeg | moq import fmp4` of the normalized ad (two local
  processes, see `sgai/ad-publish.mjs`), from the ad's own frame 0 — there is no
  continuously-looping ad stream to land mid-file on. Each ad break publishes
  under its own unique broadcast name (`<name>-ad-0.hang`, `<name>-ad-1.hang`,
  ...) rather than reusing one name across a kill+restart, since a relay may
  not clean up a killed producer's registration promptly enough for a
  same-named replacement to be routed to correctly. The name is carried to a
  subscriber in the record's `segmentation_upid_uri` field.
  `sgai/transport.mjs` holds the Node-specific relay connection workarounds
  (no native WebTransport, self-signed cert, and `WebSocket` and
  `Promise.withResolvers` polyfills for Node 20 on the host; the image runs
  Node 24) shared by this script and the debug subscriber below.

The four records emitted per ad break, in order: `Ad Start` (carries the
per-break ad broadcast name), `Placement Opportunity Start`, `Ad End`,
`Placement Opportunity End`. A real subscriber is expected to `UNSUBSCRIBE`
from content on `Placement Opportunity Start`, `FETCH` the ad broadcast named
in `Ad Start`, and `RESUBSCRIBE` to content on `Placement Opportunity End`.

On the `events` track, each ad-break cycle is one MoQ group, and each record
is one frame in that group. A group travels on one QUIC stream, so its
records arrive complete and in order. A new group starts with the first
record of the next cycle. If you subscribe in the middle of a cycle, you
first get the records of that cycle that were already sent. For example, if
you join during an ad break, you still get its `Ad Start`. To read the track
without losing records, read each group until it ends
(`recvGroup()`, then `readJson()` on the group, as
`sgai/debug-subscriber.mjs` does). `@moq/net`'s `ordered()` reader is made
for the live edge: it can skip an older group once a newer one exists.

### Media Timeline

`sgai/ad-decisioning-publisher.mjs` also subscribes to the content
broadcast's own video track — never affecting its playback — purely to
observe it, and publishes a real `mediatime` track (`packaging:
"mediatimeline"`, entries `[mediaTimeMs, [groupId, objectId], wallClockMs]`,
per draft-ietf-moq-msf's explicit-entry format). `groupId`/`objectId` are
read straight off the wire (the relay's own Group/object sequence numbers),
not derived or guessed; `mediaTimeMs` comes from parsing the real `tfdt` box
in each object's fMP4 fragment (`sgai/media-timeline.mjs`, sharing its box
parser with `ssai/impression-tracker.mjs` via `lib/fmp4.mjs`). One entry is
emitted per Group (i.e. per keyframe/GOP boundary), matching the spec's own
illustrative sampling cadence.

**Simplification**: this track lives on the events broadcast (co-published
alongside `events`), not on the Media Publisher's own broadcast as the
architecture slides show — this sandbox's content publish is `moq import
fmp4`, an off-the-shelf binary this repo doesn't control and can't attach an
extra track to directly.

### Regional blackout

`--blackout-at N` (SGAI only) fires a one-shot **Program Blackout Override**
record (`segmentation_type_id: "0x18"`) `N` seconds into the run, per the
SGAI-over-MOQ spec's regional-blackout example: `no_regional_blackout_flag:
false` plus a `segmentation_upid_uri` pointing at alternate content, followed
`--blackout-length` seconds later (default `10`) by a restore record
(`no_regional_blackout_flag: true`, same `segmentation_event_id`). Override
the alternate-content URI with `--blackout-alt-upid`. A real affiliate
headend is expected to switch to the alternate content on the first record
and back to the normal feed on the second.

```bash
./stream.sh bbb --sgai-mode --blackout-at 45 --blackout-length 15
```

### MOQ URL format

Every `segmentation_upid_uri` this repo builds (ad upids, blackout alt-content
upids, in both CSAI and SGAI) is a real `moqt://` URL built by
`lib/msf-uri.mjs`'s `buildUri()`/`parseUri()`, following the `ns=`/`t=` query
convention shown in the architecture slides (e.g.
`moqt://example.com/relay-app/relayID?ns=customerID/broadcastID&t=video`) —
e.g. `moqt://localhost?ns=bbb-ad-0.hang`. `ns=` carries the broadcast path;
`t=` (track) is included only when the target track is known in advance —
which it usually isn't for an ad broadcast, since `moq-cli` only assigns its
actual track name once it starts publishing. This convention is shown only as
an informal example in the slides (draft-ietf-moq-msf's own ABNF leaves the
query's internal structure unspecified), and is adapted here to this
sandbox's flat broadcast naming rather than the slides' hierarchical
customerID/broadcastID pair, which this sandbox has no equivalent of.
`sgai/debug-subscriber.mjs` parses any upid it receives back into
`{ endpoint, namespace, track }` and logs it (`-- ns=... t=...`).

### Ad personalization (`%token%` substitution)

`--personalized-ads` (SGAI only) templates each ad's `segmentation_upid_uri`
with a `%token%` placeholder in the query string (e.g.
`moqt://localhost?ns=bbb-ad-0.hang&tok=%token%`), per draft-ietf-moq-msf's
Variable Substitution mechanism: a subscriber resolves `%varname%`
placeholders **client-side**, from the fragment (`#...`) of the URI it
connected with — never from a query parameter — using whatever token its own
session carries (see the draft's own example:
`moqt://relay.example.com/live#namespace--name&token=XYZ789` resolves a
`%token%` field to `XYZ789`). `sgai/debug-subscriber.mjs` simulates that: a
fragment on its own `--url` (e.g. `--url "http://localhost:4443#token=XYZ789"`)
is parsed the same way and resolved against any record it receives
(`lib/msf-uri.mjs`). This is orthogonal to the per-break unique broadcast
naming above, which solves a different problem (safe reuse across
kill+restart, not personalization) — the two combine freely.

### Ad creative signaling (draft-riedl)

The SCTE-35 records say *when* an ad break starts and ends. They don't say
*which* ad plays, how long it is, or which tracking URLs to call while it
plays. [draft-riedl-moq-ad-creative-signaling-00](https://datatracker.ietf.org/doc/draft-riedl-moq-ad-creative-signaling/)
adds that part. It carries SVTA 2053-1 ad creative signaling on its own MSF
Event Timeline track, next to the SCTE-35 track (never mixed into it).

What this sandbox implements:

- **A `creatives` track** on `<name>-events`, with the catalog fields the draft
  asks for (section 3): `packaging: "eventtimeline"`,
  `eventType: "urn:svta:advertising-wg:ad-creative-signaling"`,
  `depends: ["mediatime"]`.
- **One record per ad break**, in the draft's record format (section 4): one
  index field `m` and a `data` field with a Version 2 envelope
  (`"version": 2, "type": "pod"`). The pod has one `linear` slot with the
  creative id (`identifiers`), its `duration` in seconds, and `tracking`
  entries (`type` + `urls`) for `impression`, `firstQuartile`, `midpoint`,
  `thirdQuartile` and `complete`. The pod itself has `podStart` and `podEnd`.
  This is the shape of the draft's worked example (section 6).
- **Timing** (section 5): the record has the same `m` as the break's SCTE-35
  `Ad Start`, so a player can match the two. It goes out at the start of the
  cycle, `--ad-break-every` seconds before the break: more than the "one full
  Group" of lead the draft asks for.
- **A beacon sink**: the tracking URLs point at the dashboard server,
  `GET /beacon/<event>?pod=..&creative=..&cid=..`. It logs each hit to the log
  stream (`[dashboard] beacon midpoint pod=po-1001 creative=ad-2001 cid=...`)
  and answers `204`. It stands in for the draft's "beacon proxy" (section 7):
  it counts one hit per event, pod, creative and client id, and logs repeats
  as `(duplicate)`. The base URL is `http://localhost:<dashboard port>/beacon`,
  or `--beacon-base` on the publisher.
- **The dashboard player** fires the URLs while the ad plays: `impression` and
  `podStart` on the first ad frame drawn, the quartiles by the time played
  since then, `complete` and `podEnd` at the end of the break. Each request
  gets a random per-page client id (`cid`, section 7.1). The **Ad tracking**
  list under the event list shows every request with its time.
- **The debug subscriber** logs each creative record, and with
  `--fire-beacons true` it calls the tracking URLs at the same times, so CI can
  check the beacon sink without a browser.

The pure helpers (record check, reading both tracking shapes, the quartile
schedule) are in `lib/ad-tracking.mjs`, with unit tests in
`test/ad-tracking.test.mjs`. The SSAI tracker uses the same quartile table.

Gaps, and what doesn't map to this sandbox:

- **Two tracking shapes.** The worked example (section 6) uses
  `tracking: [{ type, urls }]` with times in seconds. The appendix uses
  `trackingEvents: [{ event, startTime, urls }]` with times in milliseconds.
  The draft doesn't say which one wins. The publisher writes the worked-example
  shape; the reader accepts both.
- **No `$remote` resolution.** `$remote` fields are read but not fetched.
  There is no load shaping (random delay before requests, section 7.2), and
  no `verifications` (OMSDK) scripts are loaded.
- **http, not https.** The draft accepts only `https` tracking URLs
  (section 11). The beacon sink is plain http on localhost, so http is
  allowed too. Other schemes are dropped.
- **Media time.** `m` is the publisher's ad-break schedule in milliseconds,
  the same clock as the SCTE-35 records. It is not read from the media, like
  the rest of SGAI here.
- **Where the ad is.** SVTA 2053-1 has no field for a MoQ broadcast, so the
  ad's location stays in the SCTE-35 `Ad Start`'s `segmentation_upid_uri`.
  The creative id is `ad-<event id>` with the scheme `urn:moq-lab:creative-id`.
- **Only `pod` envelopes** are read (the draft recommends one pod per
  placement opportunity). `slot` and `trackingEvent` envelopes pass the check
  but are not played. Live updates of a pod (open issue 2 in the draft) are
  not handled.
- **`complete` at the end of a break.** The break ends on the publisher's
  clock, a little before the player has drawn the last ad frame. So at the end
  of a break the player also fires what is due in the next 1.5 seconds. If
  the ad never drew a frame, nothing fires.

### Inspect it in isolation

No browser or player needed — three terminals. The debug subscriber in step
3 runs on your host, so it needs Node.js >=20 and a `pnpm install` in this
repo first (it is a debug tool; the stream itself doesn't need it):

```bash
# 1. Confirm the content and events broadcasts are announced (the ad broadcast only
#    appears once the first ad break actually starts, under its own per-break name --
#    see "What runs where" above)
curl http://localhost:4443/announced

# 2. Sanity-check the events catalog (a real @moq/msf catalog; three tracks,
#    "events", "mediatime" and "creatives" -- see "Media Timeline" and
#    "Ad creative signaling" above)
curl -s http://localhost:4443/fetch/bbb-events/catalog | jq

# 3. Watch the Event Timeline and Media Timeline live, with simulated subscriber
#    actions. The #token=... fragment on --url is optional -- pass it to see
#    %token% resolution in action (see "Ad personalization" above; only does
#    anything with --personalized-ads).
# Note: http://, not https:// -- see the callout below.
node sgai/debug-subscriber.mjs \
  --url "http://localhost:4443#token=XYZ789" --events-broadcast bbb-events \
  --content-broadcast bbb.hang --ad-broadcast bbb-ad.hang
```

The subscriber script prints each SCTE-35 record (Placement Opportunity
Start/End, Ad Start/End, Program Blackout Override) and each Media Timeline
entry as they arrive, plus the action a real subscriber would take
(`UNSUBSCRIBE` content / `FETCH` ad / `RESUBSCRIBE` content / enforce or
restore a blackout) — logged only, no playback is actually driven.

**Why `http://...` and not `https://` for these two scripts:** Node has no
native WebTransport, so `@moq/net` (used by both `ad-decisioning-publisher.mjs`
and `debug-subscriber.mjs`) falls back to a WebSocket transport. The relay's
`web.http` listener (the same one serving `/announced` and `/fetch`) is
plain HTTP — TLS (`tls.generate` in `run-stream.sh`'s `relay.toml`) only
applies to its separate QUIC/WebTransport listener on the UDP side, which is
what the browser player uses. Passing `https://` here gets converted to
`wss://` and fails the TLS handshake against a plain-HTTP port ("wrong
version number"). This only affects the two Node scripts in `sgai/` — the
player's `moq.url` config in section 4 correctly uses `https://`.

**With `--auth` or `--auth-key`:** add `?jwt=<viewer token>` (printed by
`stream.sh` at startup) to the `curl` URLs and to `--url`. Put it before the
`#token=...` fragment:
`--url "http://localhost:4443/?jwt=<viewer token>#token=XYZ789"`.

**A player that acts on it**: start the stream with `--sgai-mode
--dashboard` and open the dashboard. Its **Player** card reads the events
broadcast and switches between the content and ad broadcasts, as described
in section 9. `sgai/debug-subscriber.mjs` above only logs what a player
would do.

---

## 8. Relay HTTP API

The relay exposes a plain HTTP API on the same port (TCP) alongside the QUIC
stream (UDP). You can use it to inspect what is being served.

```bash
# List all active broadcasts
curl http://localhost:4443/announced

# Fetch the catalog for a single-rendition stream
curl -s http://localhost:4443/fetch/bbb.hang/catalog.json | jq

# Fetch the catalog for an --abr-ladder stream
curl -s http://localhost:4443/fetch/bbb.multi.hang/catalog.json | jq

# Fetch the SGAI events catalog (see section 7)
curl -s http://localhost:4443/fetch/bbb-events/catalog | jq
```

The `/announced` endpoint is also used by the container startup script to
know when the relay is ready before publishing starts.

With `--auth` or `--auth-key`, every call needs a token, or the relay answers
`401`. Add the viewer token that `stream.sh` prints:

```bash
curl "http://localhost:4443/announced?jwt=<viewer token>"
```

---

## 9. Dashboard: real-time monitoring

`--dashboard` serves a web page from the same container as the stream. It
shows live transport and media metrics for the broadcast, plus the
container's own logs. It works with every mode and flag above.

### Step by step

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

### What you see

- **Header:** the connection state, a **Transport** badge (WebTransport
  (QUIC) or WebSocket (TCP)), and a **Force WebSocket** button. See
  [WebTransport or WebSocket](#webtransport-or-websocket).
- **Player:** the stream, played with
  [`@moq/watch`](https://www.npmjs.com/package/@moq/watch). Audio starts
  muted (browsers block sound until you click); use **Unmute**. With
  `--sgai-mode`, the player also reads the Event Timeline (section 7) and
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

### Where the numbers come from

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

### WebTransport or WebSocket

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
[`udp-blocked` network profile](#network-lab---netem).

Over WebSocket, everything goes over one TCP connection: a lost packet holds
back all the data behind it (head-of-line blocking). On a clean local
network you will not see a difference. With loss or delay, frames arrive in
bursts. The packet loss stat shows "—", because only WebTransport reports it.

### Wire protocols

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

### How it fits together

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

### Working on the UI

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

### Go live from webcam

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

### MoQ vs HLS (`--compare-hls`)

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

- **MoQ** is the end-to-end latency from "Where the numbers come from"
  above: from the source to the frame's arrival in this browser. It does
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

### Network lab (`--netem`)

`--netem PROFILE` makes the network between the relay and its viewers worse,
with Linux [netem](https://man7.org/linux/man-pages/man8/tc-netem.8.html).
Use it to see how MoQ behaves on a bad network: the charts above show what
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

#### `udp-blocked`: the WebSocket fallback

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

### Limitations

- Browsers differ in what WebTransport reports. Packet loss and the
  QUIC-level bitrate need `getStats()`; without it they show "—" or fall back
  to the payload bitrate. The tile says which source it is using. RTT falls
  back to the relay's `PROBE` estimate.
- Each open dashboard tab opens two sessions on the relay: one for the
  measurements and one for the player. With `--sgai-mode` there is a third
  one, for the Event Timeline.

---

## 10. Troubleshooting

**"Podman is not ready"**
`stream.sh` tries to set up the `podman machine` for you on macOS on first
use — if it still can't get ready (e.g. the machine failed to start), run
`podman machine init && podman machine start` by hand and check the output.
On Linux, make sure the `podman` package itself is installed. You can check
readiness at any time with `podman info`.

**"Missing assets/\<name\>.mp4"**
The content file is not where the script expects it. Check that the file is
in `assets/` and that the name matches what you typed on the command line (no
`.mp4` extension in the command).

**"cannot read the source: ..." (with `--source`)**
The container couldn't read the URL. The rest of the message is ffmpeg's
reason, for example `Server returned 404 Not Found` (wrong URL), `no answer
within 60s` (the server is too slow or blocks the request), or `Invalid data
found` (not an MP4, HLS, or DASH stream). The URL is read from inside the
container, so `localhost` there is the container itself, not your machine.

Some HLS streams fail with `detected format eac3 extension eac3 mismatches
allowed extensions`. The ffmpeg version in the image (Debian bookworm, 5.1)
refuses segment files with an `.ec3` extension, for example in Apple's
`bipbop` examples. Use another stream.

**"the URL contains backslashes" (with `--source`)**
When you paste a URL, zsh can add a `\` before `?`, `=`, `&`, `~`, and `*`.
Inside quotes, the `\` stays in the URL. On a signed URL (a CDN token like
`?hdnts=...`), this makes the server answer `403 Forbidden`. Remove the
backslashes and put the URL in single quotes:

```bash
./stream.sh --source 'https://example.com/master.m3u8?token=abc&x=1'
```

**"has no variant with both a video and an audio track" (with `--source`)**
The stream has no audio, or no video. `--source` needs both, like a file in
`assets/`.

**The stream stops after a while (with `--source`)**
An on-demand source plays once, then the run ends with `Source ended.`. A
live source ends the run when the server ends the stream, or when a request
gets no answer for 15 seconds; ffmpeg's reason is printed just before.

**"Ad normalization failed; falling back to content-only stream"**
The ad file (`assets/ad.mp4`) exists but `ffmpeg` could not transcode it.
Check that it is a valid MP4 file with at least one video and one audio
stream. Run `ffprobe assets/ad.mp4` locally to inspect it.

**The relay starts but the player does not connect**
Your browser blocks self-signed certificates on QUIC by default. Open
`https://localhost:4443` directly in the browser, accept the certificate
warning, then reload the player page.

**`401 Unauthorized`, or the player can't connect (with `--auth`/`--auth-key`)**
The request has no token, or the token is wrong. Check that the URL has
`?jwt=<token>` and that the token is the one `stream.sh` printed in **this**
run: with `--auth`, every run makes a new key, so old tokens stop working.
Viewer tokens also expire after 24 hours. A viewer token can't publish.

**`connection closed err=the auth server refused the session` in the log (without `--auth`)**
The player connects with a token (`?jwt=...` in its URL, often left over from
an earlier `--auth` run), but this run's relay is public. A public relay
refuses every request that carries a token (HTTP `401` for the HTTP API). The player keeps reconnecting,
so the line repeats. Remove `?jwt=...` from the player's URL, or start the
stream with `--auth`/`--auth-key` and use the URL that `stream.sh` prints.

**`UDP receive buffer is smaller than requested` in the log**
This is only a warning from `moq-relay` and `moq`. The Podman machine allows
smaller UDP buffers than they ask for. On a local machine this is fine. Under
heavy load it can cause packet loss.

**The stream freezes at the ad→content transition (SSAI)**
This can happen if the ad file has a very different frame rate or resolution
and the normalization step did not run successfully. Check the Podman logs for
`SSAI: normalizing ad...` and for any ffmpeg error messages.

**`sgai/debug-subscriber.mjs` fails with a module-not-found error**
Run `pnpm install` in this repo first: `sgai/*.mjs` depends on `@moq/net`,
`@moq/msf`, `ws`, and `zod`, declared in this repo's own `package.json`.
`--sgai-mode` itself doesn't need this: the image has its own copy.

**Port already in use**
Another process is using port 4443. Pass a different port with `--port N`,
and update the player's `moq.url` to match.

**The dashboard page doesn't load, or shows "Could not reach the dashboard server"**
Check that you passed `--dashboard` and that the port isn't already in use
on your machine (`--dashboard-port N` picks another one). The server logs
`[dashboard] ... serving on port N` when it starts. If the page loads but
stays on **Connecting**, the browser can't reach the relay on UDP/TCP
`--port`: check that nothing else holds that port.

**The first build takes too long**
`moq` and `moq-relay` are downloaded as prebuilt binaries, not compiled, so
this should only take a few seconds beyond the base image pull. If a build is
taking minutes, check your network connection to GitHub releases rather than
assuming a source compile is happening. Subsequent builds use Podman's
layer cache and are faster still. To force a fresh build: `podman rmi moq-lab`.
The first build also pulls `node:24-slim` and installs the dashboard's UI
dependencies (about a minute). After that, this step re-runs only when
something under `dashboard/` changes.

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
