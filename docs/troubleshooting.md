# Troubleshooting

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
