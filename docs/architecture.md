# How moq-lab works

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
run `sgai/debug-subscriber.mjs` (see [SGAI](modes/sgai.md))
or edit the code (see [CONTRIBUTING.md](../CONTRIBUTING.md)).

`dashboard/` is its own pnpm project with its own `package.json`. You never
need to install it yourself: the `Containerfile` builds it in a separate
stage, and only the static output plus a small dependency-free Node server
end up in the image. See [Dashboard](dashboard.md).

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
described in the docs pages.

The content comes from a file, `assets/<name>.mp4`, or from a URL with
`--source` (an MP4, HLS, or DASH stream; see [Stream from a
URL](stream-from-url.md)).

**SSAI** (`--ssai-mode`, Server-Side Ad Insertion) splices real ad video into
the content stream server-side, in a continuous loop, as one already-stitched
track — the client has no visibility into where the ad break is. See [SSAI](modes/ssai.md).

**CSAI** (`--csai-mode`, client-side ad insertion signaling) leaves the
content stream untouched and adds a real SCTE-35 Break Start/Break End track
alongside it, for a client to subscribe to and act on itself — no server-side
switching. See [CSAI](modes/csai.md).

**SGAI** (`--sgai-mode`, Server-Guided Ad Insertion) is in between: content,
ad, and ad-decisioning signaling are published as three **independent** MoQ
broadcasts, and a subscriber is expected to consume the signaling track to
decide when to switch between the content and ad broadcasts itself — the
server signals the opportunity, but doesn't splice anything. See [SGAI](modes/sgai.md).
