# Getting started

## Requirements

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
to run the optional `sgai/debug-subscriber.mjs` ([SGAI](modes/sgai.md)) or to work on the
code.

## Prebuilt image (optional)

`stream.sh` builds the image on your machine, which only takes a few
seconds after the first base image pull. Each release also publishes a
multi-arch image (linux/amd64 and linux/arm64) on GitHub's registry:

```bash
podman pull ghcr.io/pzanella/moq-lab:latest   # or a version: ghcr.io/pzanella/moq-lab:1.0.0
```

By default `stream.sh` still builds its own `moq-lab` image. To run the
prebuilt one instead, with no build, set two environment variables (see
[All flags](flags.md#environment-variables)):

```bash
MOQ_LAB_IMAGE=ghcr.io/pzanella/moq-lab:latest MOQ_LAB_NO_BUILD=1 ./stream.sh bbb
```

The prebuilt image is also handy to run the tools in it without cloning the
repo, for example `podman run --rm --entrypoint moq ghcr.io/pzanella/moq-lab:latest --help`.
There is no image before the first release (see
[CONTRIBUTING.md](../CONTRIBUTING.md#releasing)).

## Add your video files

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
stream. See [Stream from a URL](stream-from-url.md).

## Run it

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

### npm/pnpm shortcut

```bash
pnpm stream                  # same as: ./stream.sh bbb
```

For the ad modes and the other flags, see [All flags](flags.md) and the
[README](../README.md#docs) list of pages.

## What you get

### Stream URL

```
https://localhost:4443
```

The relay uses a self-signed TLS certificate (generated at startup). Your
browser will warn about it; accept it once and the player will work.

With `--auth` or `--auth-key`, use the URL that `stream.sh` prints instead.
It has the viewer token in it: `https://localhost:4443/?jwt=<token>` (see
[Access control](access-control.md)).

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
