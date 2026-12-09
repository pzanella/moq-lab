# Changelog

All notable changes to this repo are documented here. The format loosely
follows [Keep a Changelog](https://keepachangelog.com/). Older entries are
grouped by date. From the first release on, each release gets a
`## X.Y.Z - YYYY-MM-DD` section, and the release workflow uses that section
as the GitHub release notes (CONTRIBUTING.md, "Releasing").

When you bump a pinned dependency (`@moq/net`/`@moq/msf` in `package.json`,
`moq-cli`/`moq-relay` in the `Containerfile` — see CONTRIBUTING.md), add an entry
here in the same PR: what moved, from/to which version, and whether you found
any breaking changes worth flagging for the next person to bump.

## Unreleased

### Added
- Release process. Pushing a `vX.Y.Z` tag runs the new
  `.github/workflows/release.yml`. It checks that the tag matches the
  `package.json` version and that CHANGELOG.md has a `## X.Y.Z` section. Then
  it builds the image for linux/amd64 and linux/arm64, pushes it to
  `ghcr.io/pzanella/moq-lab:X.Y.Z` and `:latest`, and creates the GitHub
  release with that CHANGELOG section as notes. A manual run (dry run by
  default) and PRs that change the workflow only build, and push nothing. No
  release is cut yet. See CONTRIBUTING.md, "Releasing", and
  docs/getting-started.md for how to pull the image.
- `scenario.mjs`: repeatable chaos scenarios against a running
  `--dashboard` stream (`smoke`, `stadium`, `edge-failover`, `bad-network`).
  It runs timed steps (viewers, netem profiles, edge stop and start), reads
  `/api/relay` every second, and writes a JSON report and a CSV: per-step
  min/avg/max subscribers, egress, ingress, fan-out, and the recovery time
  after an edge stop. It refuses a scenario the stream can't run (no
  `--cluster`, no `--netem`). CI runs `smoke` in the dashboard job. See
  docs/scenarios.md.
- `stream.sh` reads two environment variables: `MOQ_LAB_IMAGE` sets the image
  tag (default `moq-lab`), and `MOQ_LAB_NO_BUILD=1` runs that image without
  `podman build`. `-it` is only passed from a terminal (without one, podman
  only warned "The input device is not a TTY"). See docs/flags.md, "Environment variables".
- CI job `smoke-test-stream-sh`: runs the real `./stream.sh` (not `podman run`
  with positional arguments) for `--dashboard`, `--cluster`, `--compare-hls`,
  `--dvr`, `--live` (an ffmpeg RTMP push) and `--sgai-mode`, checks the main
  endpoint of each, then stops it with `SIGINT` and checks for a clean exit.
  The same checks run locally with `test/stream-sh-smoke.sh`. See
  CONTRIBUTING.md, "Test `stream.sh` end to end".
- `pnpm lint`: Biome in lint mode only (no formatting) on all JS and JSX,
  and `tsc --checkJs` (no TypeScript files, no build step) on `lib/`,
  `dashboard/server/`, `sgai/`, `ssai/` and `csai/`. CI's `lint` job runs it.
  CONTRIBUTING.md, "Lint and type check".
- Wire protocols: the dashboard shows which MoQ protocol its session speaks
  in a **Protocol** badge next to **Transport**: `moq-lite-06` (the default)
  or `moq-transport-draft-NN` (the IETF draft). **Force IETF draft** reloads
  the page with `?protocol=moq-transport-21`; any version from moq-lite-03 to
  -06 and moq-transport-15 to -22 works in the URL. New
  `lib/protocol-check.mjs` connects once per version and reads the catalog
  and a video frame; CI runs it, and moq-cli with `--connect-version` (QUIC,
  including draft-14), in the base smoke test. All versions work against
  moq-relay 0.17.19. `@moq/net` 0.4.8 can't reach draft-14 (it is chosen in
  SETUP, where `@moq/net` offers moq-lite-02 first). See docs/wire-protocols.md.
- SGAI ad creative signaling, per draft-riedl-moq-ad-creative-signaling-00
  (SVTA 2053-1 on an MSF Event Timeline). The Ad Decisioning Publisher now
  also publishes a `creatives` track on `<name>-events`: one pod record per ad
  break, with the creative id, its duration, and tracking URLs for
  `impression`, the quartiles, `complete`, `podStart` and `podEnd`. The
  dashboard server has a beacon sink, `GET /beacon/<event>`, that logs each hit
  to the log stream. The dashboard player fires the tracking URLs while the ad
  plays and shows them in a new **Ad tracking** list. `debug-subscriber.mjs
  --fire-beacons true` does the same headless, and CI checks that every
  creative record arrives and that the beacon sink gets all seven events.
  Helpers and tests: `lib/ad-tracking.mjs`, `test/ad-tracking.test.mjs`. The
  gaps (no `$remote` fetch, http beacons, no verification scripts, two
  tracking shapes in the draft) are listed in docs/modes/sgai.md, "Ad creative
  signaling (draft-riedl)".
- Rewind (DVR): `stream.sh --dvr [SECONDS]` keeps SECONDS (default 60) of
  past groups in the relay. It sets `moq import --max-age` and the relay's
  `[cache] duration` to the same value, and runs one headless subscriber so
  the relay keeps caching with no viewer. With `--dashboard`, the player gets
  **◀ 10 s** / **Live** buttons and a **Behind live** readout (a new
  `<moq-watch>` subscription with a longer `delay`, which starts from a past
  group), and a **Fetch a past group** button that gets an old group with a
  FETCH over the relay's HTTP `/fetch`. Base stream only. See
  docs/dvr.md. CI: new job `smoke-test-podman-dvr`.
- The weekly upstream check (`.github/scripts/upstream-check.sh`) now also
  reports new `@moq/watch` and `@moq/publish` releases. Dependabot skips
  `@moq/*`, so before this nothing told you about them.
- Live ingest: `stream.sh --live` needs no video file. The container waits
  for a push from OBS or ffmpeg on `rtmp://localhost:1935/live` (any stream
  key) or `srt://localhost:9000?streamid=live`, and publishes it to the relay
  as `live.hang` (or `<name>.hang`). It uses moq-cli 0.14.8's own listeners,
  `moq import rtmp --listen` and `moq import srt --listen`, so no ffmpeg runs
  in the container. `--rtmp-port N` and `--srt-port N` change the host ports.
  Refused with `--source`, `--abr-ladder`, and the ad modes. With
  `--dashboard`, a **Live ingest** card shows the URLs to push to.
  docs/live-ingest.md lists the OBS settings (H.264/AAC, keyframe every 1-2 s).
- Dashboard: a **Go live from webcam** card publishes the browser's camera
  with `@moq/publish` 0.5.3 as `<name>-webcam.hang`, plays it back through the
  relay with `@moq/watch`, and shows the capture-to-screen latency. The card
  loads on its own, so `@moq/publish` does not grow the main bundle. Not with
  `--auth`.
- New CI job `smoke-test-podman-live` (pushes a test pattern over RTMP and
  then SRT, and checks the broadcast and its catalog) and unit tests in
  `test/live.test.mjs`.
- Media formats: `stream.sh --format cmaf|legacy|loc` picks the container of
  the media tracks for the base stream. `cmaf` (the default) is what the
  sandbox always published: fMP4 into `moq import fmp4`. `legacy` sends
  MPEG-TS into `moq import ts`, which publishes hang's legacy container.
  Both are tested with `--abr-ladder`, `--dashboard`, and `--compare-hls`. `loc` (draft-ietf-moq-loc) stops with a clear error:
  moq-cli 0.14.8 has no input that writes it. The ad modes and
  `--live` (its RTMP/SRT listeners always write legacy) refuse `--format`. The dashboard reads the container from the catalog and shows
  it in the header (**Format**) and in a new **Container** stat, in red if
  `@moq/watch` can't play it. With `--format legacy` the dashboard's ingest
  tap reads MPEG-TS, so the end-to-end latency still works. The TS helpers
  of `csai/ts-injector.mjs` moved to `lib/mpegts.mjs`. New CI job
  `smoke-test-podman-formats` and unit tests in `test/media-format.test.mjs`
  and `test/mpegts.test.mjs`. See docs/media-formats.md.
- Relay cluster: `stream.sh --cluster` runs MoQ like a CDN. The container
  starts an origin relay on `--port` (the publisher connects here) and two
  edge relays on `--port`+1 and `--port`+2, linked with moq-relay 0.17.8's
  `[cluster]` config (`connect = ["http://127.0.0.1:<port>/"]`). Viewers
  connect to an edge, and each edge pulls a track from the origin once. Each
  relay has its own internal listener (`9101`, `9102`, `9103`). Works with
  `--auth` (the edges dial with the publish token); refused with `--netem`.
  The ad modes start the edges too, but CI only tests the base stream. With `--dashboard`, the player plays from an edge,
  and the Relay card becomes **Relay cluster**: a topology line, one row per
  relay, origin and edge egress charts, and **Stop edge N** / **Start edge
  N** buttons. When an edge stops, its headless viewers and the page's player
  move to the other edge (failover). New endpoint `POST /api/relay/edge`,
  and `/api/relay` gets a `nodes` list. New CI job
  `smoke-test-podman-cluster` and unit tests in `test/cluster.test.mjs`. See
  docs/cluster.md.
- WebSocket fallback: the dashboard header has a **Transport** badge
  (WebTransport (QUIC) or WebSocket (TCP)), and the Player card shows the
  player's own transport. **Force WebSocket** reloads the page with
  `?transport=websocket`, which hides `window.WebTransport` so every session
  uses WebSocket, as in Safari. (`@moq/net` 0.4.6 has no option to turn off
  WebTransport.) New `--netem udp-blocked` profile: it drops only the relay's
  UDP (QUIC) packets, so new sessions fall back to WebSocket over TCP; an
  open WebTransport session freezes for about 10 s, then reconnects over
  WebSocket. The CI job `smoke-test-podman-netem` checks that the stream
  plays over WebSocket with `udp-blocked` on (`lib/websocket-check.mjs`).
  Unit tests: `test/netem.test.mjs` (UDP-only filters) and
  `test/transport.test.mjs` (transport label and URL switch).
- Dashboard: a **Relay** card shows what moq-relay itself sees: connected
  sessions, subscribers, publishers, and egress/ingress in Mbps, with charts.
  The data comes from the relay's internal listener (`/sessions` and
  Prometheus `/metrics`), which `run-stream.sh` now turns on at
  `127.0.0.1:9101` inside the container, with `[stats] enabled = true` so
  the traffic counters are filled. **Add 10 viewers** / **Remove viewers**
  start and stop headless `moq export` subscribers inside the container (max
  50), to show the relay's fan-out: egress grows with each viewer, ingress
  stays the same. New endpoints `GET /api/relay` and
  `POST /api/relay/viewers`. The CI job `smoke-test-podman-dashboard` checks
  both, and `test/relay-metrics.test.mjs` tests the Prometheus parser.
- MoQ vs HLS: `stream.sh --dashboard --compare-hls` plays the same live
  stream over MoQ and over HLS side by side in the dashboard, with a big
  latency number under each and "HLS is N× slower". The HLS copy comes from
  moq-cli's own `moq export hls` (the MoQ -> HLS bridge), on the container's
  loopback; the dashboard server forwards it under `/hls/` (same origin), and
  `/api/config` gives its URL as `hls`. The HLS player is hls.js (new
  dependency, loaded only in this view) with default settings: plain HLS,
  not LL-HLS. The HLS latency is wall clock minus `EXT-X-PROGRAM-DATE-TIME`
  of the frame on screen, with the same clock corrections as the MoQ number.
  Base stream only: refused with the ad modes. New CI job
  `smoke-test-podman-compare-hls` and unit tests in
  `test/compare-hls.test.mjs`. See docs/compare-hls.md.
- Unit tests in `test/`, run with `node --test` (or `pnpm test`). They check
  the pure modules: the SCTE-35 encoder, fMP4 parsing, MOQ URLs, Event
  Timeline records, the ingest clock, the netem filters, and the dashboard's
  number formatting. They need no Podman and no `pnpm install`, so CI's
  `lint` job runs them in a few seconds, before the slow smoke tests.
- Network lab: `stream.sh --netem PROFILE` (`mobile`, `lossy`,
  `congested`, `satellite`, `off`) shapes what the relay sends to its
  viewers with Linux netem. The profiles are in the new `lib/netem.mjs`. With
  `--dashboard`, a **Network lab** card switches profiles at runtime
  (`GET`/`POST /api/netem`, which only accepts a profile name and needs
  `Content-Type: application/json`). Only relay -> viewer traffic is shaped:
  not the ingest, and not the dashboard's HTTP API. A prio qdisc and a u32
  filter on the relay port do this on both `eth0` and `lo`, because with
  rootless Podman the viewer traffic reaches the relay over `lo`. The
  container gets `NET_ADMIN` only with `--netem`. The image now includes
  `iproute2`. New CI job `smoke-test-podman-netem`. See
  docs/network-lab.md.
- Dashboard **Player** card: plays the stream with `@moq/watch` 0.6.6 in
  every mode. With `--sgai-mode` it is the SGAI player that was missing: it
  reads the Event Timeline (`dashboard/src/lib/sgai.js`) and switches from
  the content broadcast to the ad broadcast named in `Ad Start` on
  `Placement Opportunity Start`, and back on `Placement Opportunity End`. A
  `Program Blackout Override` covers the picture. It shows the latest events
  and how long each switch took (event to first frame drawn). Every switch
  mounts a new `<moq-watch>`: changing `name` on one element reused its
  video pipeline, and the first frames of the new broadcast failed to decode
  (`EncodingError`), because content and ad share the track name `0.m4s`.
  `/api/config` now also returns `eventsBroadcast` in SGAI mode.
- Upstream tracking. `.github/workflows/upstream-check.yml` runs every
  Monday (or by hand): it compares the pinned `moq-relay`, `moq-cli`,
  `@moq/net`, and `@moq/msf` with the newest releases
  (`.github/scripts/upstream-check.sh`) and opens or updates one issue,
  "Upstream MoQ updates available". `.github/dependabot.yml` opens weekly
  grouped PRs for GitHub Actions and npm packages, except `@moq/*`, which
  move together with the binaries. CI's `lint` job now fails when the
  `moq-relay` pin in `Containerfile` and `ci.yml`, or the `@moq/net` pin in
  `package.json` and `dashboard/package.json`, don't match.
- Optional remote source: `stream.sh --source URL` publishes an MP4 file,
  an HLS playlist, or a DASH manifest (on demand or live) over MoQ, instead
  of `assets/<name>.mp4`. `<name>` then only names the broadcast (default
  `live`). Before the relay starts, the new `lib/probe-source.mjs` reads the
  URL with `ffprobe` and stops the run with the reason if it can't. From an
  HLS/DASH ladder it picks the highest-resolution variant and its audio.
  H.264/AAC is copied, anything else is re-encoded to H.264/AAC. Only
  `http(s)` URLs are accepted, and ffmpeg may only use network protocols. A
  remote source plays once (no loop). Works with `--abr-ladder`,
  `--csai-mode`, `--sgai-mode`, `--auth`, and `--dashboard`; not with
  `--ssai-mode`. Without the flag, the pipeline is unchanged. New CI job
  `smoke-test-podman-source`. See docs/stream-from-url.md.
- Optional real-time monitoring dashboard: `stream.sh --dashboard` (or
  `--dashboard-port N`, default `8080`) serves a web UI from the container.
  It shows connection state, RTT, packet loss, jitter, bitrate, resolution,
  frame rate, end-to-end latency, codecs, and a live view of the container's
  logs. The page measures its own MoQ session to the relay (WebTransport
  stats, the relay's `PROBE` RTT, frame timing). For end-to-end latency, the
  proxies before `moq import` record an ingest clock (`lib/ingest-clock.mjs`,
  and the new `dashboard/server/ingest-tap.mjs` for the base/SGAI pipeline).
  New `dashboard/` folder (React, Vite, Tailwind CSS, Chart.js; pinned
  `@moq/net` 0.3.5, same as the root), built in its own `Containerfile`
  stage. Without the flag, the pipeline is unchanged. New CI job
  `smoke-test-podman-dashboard`. See docs/dashboard.md.
- Optional JWT access control: `stream.sh --auth` (a new signing key for
  each run) or `--auth-key FILE` (your own key, so tokens stay valid across
  runs). The relay then refuses every connection and HTTP API call without a
  token signed with the key. `stream.sh` prints a subscribe-only viewer
  token (valid for 24 hours) and signs a publish token for its own
  publishers. Keys and tokens are made with `moq token` inside the image.
  Without these flags the stream stays public, as before. New CI job
  `smoke-test-podman-auth`. See docs/access-control.md.
- README: "A note on SCTE 35-2" under section 6, documenting that this repo
  implements SCTE 35-1 only — SCTE 35-2 ("Event-Based Signaling") is its
  declared replacement, not implemented here because the spec is behind
  SCTE's member paywall. Tracked as a known gap (see GitHub issue).

### Changed
- Docs: the long README is split into short pages in `docs/`, one per topic
  (`docs/modes/ssai.md`, `csai.md`, `sgai.md`, `docs/dashboard.md`,
  `docs/network-lab.md`, `docs/cluster.md`, `docs/flags.md`, and more). The
  README now has only a quick start, a list of demos (one command each), a
  feature table, and links. The text moved as it was. Comments in `stream.sh`,
  `ci.yml` and the code that pointed to a README section now point to the
  docs page. CONTRIBUTING: update the docs page in the same PR. New
  `test/docs-links.test.mjs` checks that relative links and `#anchors` in
  every Markdown file still work.
- Updated `moq-relay` 0.17.8 → 0.17.19 and `moq-cli` 0.14.8 → 0.14.20
  (`Containerfile`, and `MOQ_RELAY_VERSION` in `ci.yml`), `@moq/net`
  0.4.6 → 0.4.8 (root and `dashboard/`), and `@moq/publish` 0.5.3 → 0.5.6.
  `@moq/watch` (0.6.6) and `@moq/msf` (0.3.1) were already the newest.
  No breaking changes: all of these releases are bug and security fixes
  backported to the 0.17/0.14 release line. Nothing in `run-stream.sh`, the
  relay config, the dashboard, `sgai/` or `lib/` had to change. Two things
  to know: `@moq/publish` 0.5.6 has a new `groupDuration` option for audio
  (several frames per group), but its default is 0, so the webcam card
  still sends one audio frame per group as before. And
  `patches/@moq__msf.patch` is still needed, because `@moq/msf` 0.3.1 has
  no new release.
- The container now runs Node 24 instead of Debian bookworm's `nodejs`
  package (Node 18, end of life). The `Containerfile` copies only the `node`
  binary from the `node:24-bookworm-slim` stage, so npm and corepack stay
  out of the image. `sgai/transport.mjs` no longer sets the global `crypto`
  (Node 19 and newer have it). It keeps the `WebSocket` and
  `Promise.withResolvers` shims, because the host can still run
  `sgai/debug-subscriber.mjs` on Node 20.
- `--sgai-mode` now runs fully inside the container, so every mode needs only
  Podman on your host. The `Containerfile` installs the npm packages of
  `sgai/` in a separate build stage (with `patches/@moq__msf.patch`, runtime
  packages only, about 14 MB) and copies them into the image. `run-stream.sh`
  starts `sgai/ad-decisioning-publisher.mjs` in the background once the ad
  file is ready, so its log now also shows in the dashboard's log view. The
  ad publish of each break is now two local processes (`ffmpeg | moq`, see
  `sgai/ad-publish.mjs`) instead of a `podman exec`. `stream.sh` no longer
  needs Node.js, pnpm, or ffprobe on the host, and no longer runs
  `pnpm install`; the ad break length is now read inside the container. All
  SGAI flags work as before. The publisher's `--container-name` and
  `--relay-port` options are gone: the ad publishes use `--url`.
  `sgai/transport.mjs` also sets the global `crypto` that `@moq/net` needs,
  which the image's Node 18 doesn't have. CI's `smoke-test-podman-sgai`
  runs the publisher in the container, and checks that its log reaches the
  dashboard's log file and that every ad publish is announced in time.
  `test/ad-publish.test.mjs` tests the new helpers.
- CI runs on a fixed runner image (`ubuntu-26.04`) instead of `ubuntu-latest`.
  A new Ubuntu release once broke CI with no change in this repo. Moving to a
  new image is now a choice, made in its own PR.
- Updated `@moq/net` 0.3.5 → 0.4.6 (root and `dashboard/`) and `@moq/msf`
  0.2.2 → 0.3.1. `@moq/msf` 0.3.1 still needs `patches/@moq__msf.patch`.
  The 0.4 API is new, so `sgai/` and the dashboard were rewritten for it:
  - Connections take an `Origin.Producer`: `publish` for what a script
    announces, `consume` for what it reads. `sgai/transport.mjs`'s
    `waitForBroadcast()`/`waitForAnnounced()` wait with
    `origin.request(path, { announced: true })` instead of `announced()`.
    They take a `timeoutMs`: a timeout made with `AbortSignal.any()` and
    `AbortSignal.timeout()` could be garbage-collected on Node 20 before it
    fired, and the ad-break loop then stopped at its second break.
  - `sgai/ad-decisioning-publisher.mjs` creates its tracks up front
    (`createTrack()`) instead of answering each `requested()` track. The
    library serves every subscriber from them, and a new subscriber starts at
    the newest group from its first frame. So the copy of the current cycle's
    events kept for late subscribers is no longer needed.
  - Readers use `track(name).subscribe()`, with `.ordered()` where they read
    frames (`readFrameSequence()` is gone; `Ordered.readFrame()` returns the
    group and frame numbers).
  - The dashboard now talks `moq-lite-06` to the relay (was `moq-lite-05`).

  Tested end to end: SGAI in Podman (no lost events, a subscriber that joins
  late still gets the current cycle, Media Timeline, ad breaks) and the
  dashboard in Chrome.
- Updated `moq-relay` 0.14.5 → 0.17.8 and `moq-cli` 0.10.0 → 0.14.8
  (`Containerfile`, and `MOQ_RELAY_VERSION` in CI). `@moq/net` and
  `@moq/msf` stay at 0.3.5 / 0.2.2: they work with the new relay, and their
  update is a separate change. What changed for this repo:
  - Relay config: `[server] listen` is now `[listen] bind`, and
    `public = ""` is now `public = "**"` (grants are path patterns now).
  - Auth: the relay no longer checks JWTs itself. With `--auth`/`--auth-key`,
    `run-stream.sh` also starts `moq auth serve --key` in the container, and
    the relay asks it about every new session (`[auth] url`). `moq token
    generate/sign` is now `moq auth generate/sign`, and tokens grant `'**'`
    instead of `""`.
  - `moq --client-connect` is now `moq --connect`.
  - `moq import fmp4` refuses ffmpeg's `frag_every_frame` (with audio and
    video it repeats a fragment's `tfdt`). All fMP4 pipelines now use
    `-frag_duration 1000`, which also gives one fragment per sample.
  - A public relay refuses a request that carries a token with
    `the auth server refused the session` (docs/troubleshooting.md).
  - Dashboard end-to-end latency: `moq import` no longer keeps the source's
    timestamps. It gives the first frame the time it arrived, and the
    catalog's new `clock` field maps every timestamp to a wall-clock time.
    The dashboard now uses that clock. `lib/ingest-clock.mjs` no longer
    sends media/wall pairs: it sends `startLagMs`, how late the first frame
    reached `moq import` compared with the source's pace, and the browser
    adds it back. Without this the latency stayed at "Waiting for data".

  Tested end to end in Podman: base, ABR ladder, SSAI, CSAI (CUEI
  descriptor, blackout), SGAI (no lost events, Media Timeline, per-break ad
  broadcasts), auth (no token and wrong key get `401`, a viewer token
  can't publish), dashboard, and `--source` with HLS.
- `ssai/impression-tracker.mjs`'s fMP4 parser moved to `lib/fmp4.mjs`
  (`FMP4Inspector`) so the dashboard's ingest tap can share it. No behavior
  change.
- CI's `.mjs` syntax check now skips every `node_modules/`, not only the
  root one (`dashboard/` has its own).
- Replaced Docker with Podman as the container runtime, everywhere: renamed
  `Dockerfile` → `Containerfile` and `.dockerignore` → `.containerignore`,
  switched every `docker` invocation in `stream.sh`,
  `sgai/ad-decisioning-publisher.mjs` (the `podman exec`-based ad publish),
  and the CI smoke tests to `podman` (same CLI surface, so no other code
  changes needed). Renamed the CI jobs `smoke-test-docker-*` →
  `smoke-test-podman-*`; no branch protection rule referenced the old names,
  so nothing else to update there. Docs (README.md, CONTRIBUTING.md) updated
  to match, including pointing at Podman's official installer instead of
  Homebrew (Podman's own docs advise against `brew install podman` —
  community-maintained, stability not guaranteed).
- `stream.sh` now bootstraps its own prerequisites instead of requiring
  manual setup: on macOS it runs `podman machine init`/`start` on first use
  if the machine isn't ready yet (a local, disposable VM — `podman machine
  rm` undoes it — so safe to automate, unlike installing Podman itself,
  which stays a manual step), and it runs `pnpm install` automatically
  whenever `--sgai-mode` is passed (a no-op in well under a second once
  already up to date). `./stream.sh bbb --sgai-mode` is now a single command
  end to end on a machine with Podman and Node.js already installed.

- Updated dependencies to the newest versions that need no code changes:
  - `moq-cli` 0.9.5 → 0.10.0 (`Containerfile`).
  - `@moq/net` 0.2.2 → 0.3.5, `@moq/msf` 0.2.0 → 0.2.2, `ws` 8.21.1 →
    8.22.0, `zod` 4.4.3 → 4.6.5, `pnpm` 10.12.3 → 10.34.6. `@moq/msf` 0.2.2
    still needs `patches/@moq__msf.patch`.
  - GitHub Actions: `checkout` v4 → v7, `setup-node` v4 → v7,
    `upload-artifact` v4 → v7, `download-artifact` v4 → v8. The v4 actions
    run on Node.js 20, which GitHub is retiring.
  - CI downloaded `moq-relay` 0.14.3, not the 0.14.5 in the `Containerfile`.
    Both now use 0.14.5.

  Re-tested all pipeline modes end to end. Newer versions were tried and not
  taken:
  - `moq-relay` 0.14.18: it drops SGAI events that are sent close together
    much more often than 0.14.5. Even with the fix below (50 ms between
    events) it still lost one event in 6 local runs of `smoke-test-sgai`.
    0.15+ also renames config keys (`[server]` → `[listen]`, `listen` →
    `bind`).
  - `moq-cli` 0.11+: refuses ffmpeg's `frag_every_frame` output (repeated
    `tfdt` with audio and video). Moving needs new ffmpeg flags in
    `run-stream.sh` and `sgai/ad-decisioning-publisher.mjs`. 0.12+ also
    renames `--client-connect` to `--connect`.
  - `@moq/net` 0.4 / `@moq/msf` 0.3: new `Origin` based API.
    `Broadcast.Producer.requested()` and `readFrameSequence()` are gone, so
    the `sgai/` scripts need a rewrite.
  - `pnpm` 11/12: new major versions, not needed.

- Bumped `@moq/net` 0.2.1 → 0.2.2, `moq-cli` 0.9.4 → 0.9.5, `moq-relay`
  0.14.4 → 0.14.5. No breaking changes found (full `@moq/net` `.d.ts` diff:
  only new optional `origin`/Exclude-Hop fields for federated/clustered
  relay topologies, which this sandbox doesn't use). Re-verified all 6
  pipeline modes (base, SSAI, SSAI+ABR, CSAI incl. blackout, SGAI incl.
  Media Timeline/blackout/token, lightweight signaling-only) end to end
  against real binaries after the bump.

### Fixed
- CI's DVR check could fail at random: the "old" group was sometimes younger
  than the relay's 30 s cache, so it was still there without `--dvr`. The
  check now waits 20 s more before it asks for the group.
- CI's network lab check no longer assumes the container's interface is
  called `eth0`. Newer Podman (pasta) can copy the host's name, for example
  `enp39s0`. The check now reads the default-route interface, like
  `lib/netem.mjs` already does.
- `SIGINT`/`SIGTERM` without a terminal (`kill -INT`, `podman stop`) did not
  stop the base, SSAI, CSAI, or SGAI pipeline. podman-init passes the signal
  only to run-stream.sh, and bash runs its trap only after the foreground
  ffmpeg pipeline ends, which never happens with a looped file. `podman stop`
  waited its full timeout and then killed the container. run-stream.sh now
  runs the pipeline in the background and `wait`s for it, so the trap runs at
  once. `Ctrl+C` from a terminal worked before and still does.
- Dashboard, `--cluster`: when the page moved to another edge, the new
  stream monitor had no host/container clock offset, so the latency was off
  by that offset for up to 30 s, until the next clock sync. The page now
  gives the last offset to the new monitor, as it already does for the
  ingest clock. Found by the new `pnpm lint`.
- Dashboard: the end-to-end latency could stay at "—" for the whole session.
  The server sends the ingest clock once when the page connects, and after
  that only when it changes, which soon stops. When that first sample came
  before `/api/config`, it was lost. The page now keeps it and gives it to
  the monitor when the monitor starts.
- CI works again on `ubuntu-latest`, which is now Ubuntu 26.04 with a newer
  Podman. Its port forwarder (pasta) can send a connection to the container
  over IPv6. The dashboard server listened on `0.0.0.0` only, so it reset
  these connections (`curl` exit code 56). It now listens on `::`, which
  also accepts IPv4. The same forwarder hands a viewer's connection from the
  host's `::1` to the relay on eth0's IPv6 link-local address, over `lo`, so
  `lib/netem.mjs` now also shapes IPv6 traffic from the relay port (on
  `eth0`, and on `lo` to every IPv6 address of `eth0`). The publishers
  inside the container (`run-stream.sh`'s `RELAY_URL`, the SGAI ad
  publishes) now connect to `127.0.0.1` instead of `localhost`, so the
  ingest stays on a loopback address that is never shaped. `lib/netem.mjs` also no longer accepts
  a name like `constructor` as a profile.
- `stream.sh`: the Podman machine check no longer pipes into `grep -q`.
  With `pipefail`, `grep -q` can exit before `podman machine list`, and the
  pipe then fails even when a machine exists. The newer Shellcheck in CI
  reports this as SC2337.
- SGAI: events no longer get lost when two of them are sent close together.
  The cause was on the reading side: each event was its own MoQ group, and
  `@moq/net`'s track-level `readFrame()`/`readJson()` drops an older group
  as soon as a newer one exists, even when the older group's frame has not
  arrived yet. The 50 ms gap below only made this less likely. Now the
  `events` track has one group per ad-break cycle, and each event is one
  frame in it, so the events of a cycle arrive complete and in order. The
  50 ms queue is removed. `sgai/debug-subscriber.mjs` reads each group to
  its end. A subscriber that joins in the middle of a cycle now also gets
  the events of that cycle that were already sent (before, it missed them).
  New CI check `sgai/event-delivery.ci-check.mjs`, used by `smoke-test-sgai`
  and `smoke-test-podman-sgai`: it compares the publisher's log with the
  subscriber's log and fails if any event is lost. See docs/modes/sgai.md.
- SGAI: an event could be lost on the way to the subscriber when it was
  sent at the same time as another one. Each event is its own MoQ group,
  and the older of two groups written in the same tick can be skipped. The
  publisher already waited 50 ms inside the Start and End pairs, but not in
  two cases: the blackout timer runs on its own and can fire together with
  `Ad End`, and when the ad broadcast's ANNOUNCE wait lasts the whole break,
  `Ad End` was sent right after `Placement Opportunity Start`. In
  `smoke-test-sgai` this lost `Placement Opportunity Start` in every break.
  Now every event goes through one queue in
  `sgai/ad-decisioning-publisher.mjs` that keeps 50 ms between writes.
- CSAI: the SCTE-35 PID carried no traffic at all until the first real
  Break Start/End cue fired, up to `--ad-break-every` seconds into the
  stream. `moq import ts` builds its catalog from PIDs it has actually seen
  traffic on, so a player that fetched its catalog before that first cue
  never saw the SCTE-35 track — cues kept firing correctly server-side, but
  had no visible effect on that player for the rest of the session.
  `csai/scte35.mjs` gained `buildSpliceNullSection()` (a spec `splice_null()`
  command, no descriptors, nothing for a receiver to act on); `ts-injector.mjs`
  now sends one immediately at stream start and every 2s afterward,
  independent of the ad-break schedule.
- SGAI: `Ad Start` (which carries the per-break ad broadcast's name in
  `segmentation_upid_uri`) could be emitted before that broadcast was
  actually announced on the relay — `publishAdOnce()` only launches
  (detached) the `podman exec`'d `ffmpeg | moq import`, which still has to
  fork, connect, and get its ANNOUNCE processed. A subscriber that reacts to
  `Ad Start` by immediately `FETCH`ing reliably lost that race on a cold
  container (first ad break of a run, before the shell/ffmpeg/moq binaries
  are warm). `sgai/ad-decisioning-publisher.mjs` now waits for the relay's
  own ANNOUNCE via `waitForAnnounced()` before emitting `Ad Start`, capped at
  `min(8s, --ad-break-length)` so a container/ffmpeg/moq failure can't freeze
  every subsequent ad break behind one stuck wait.
- CSAI: Break Start/End `segmentation_descriptor`s never signaled
  `segmentation_duration` — `segmentation_duration_flag` was hardcoded off,
  so a subscriber saw `duration: undefined` on every cue and had no way to
  learn the avail's length without also catching Break End. `csai/scte35.mjs`'s
  `segmentationDescriptor()` gained a `segmentationDurationSeconds` option
  (writes the flag plus the 40-bit duration field, via `writeBitsBig` — the
  field is wider than 32 bits, and `writeBits`'s JS `>>>` shift wraps mod 32
  and would corrupt it); `ts-injector.mjs`'s `fireBreakCue()` now passes
  `--ad-break-length` on both Break Start and Break End.
  `csai/scte35.ci-check.mjs` gained two conformance vectors for the field,
  one large enough to exercise the >32-bit path.

## 2026-08-03

### Added
- `lib/msf-uri.mjs`'s `buildUri()`/`parseUri()`: constructs and parses full
  `moqt://` URLs with the `ns=`/`t=` query convention shown in the
  architecture slides (e.g. `moqt://localhost?ns=bbb-ad-0.hang`), instead of
  the bare `moqt://localhost/<broadcast-name>` path this repo used before.
  Wired into every `segmentation_upid_uri` this repo builds: SGAI's ad upids
  and blackout alt-content upid (`sgai/ad-decisioning-publisher.mjs`), and
  CSAI's blackout alt-content upid (`csai/ts-injector.mjs`). Moved from
  `sgai/msf-uri.mjs` to `lib/msf-uri.mjs` so both CSAI (in-container) and
  SGAI (host-side) scripts can share it.
- `sgai/debug-subscriber.mjs` now parses any upid it receives back into
  `{ endpoint, namespace, track }` via `parseUri()` and logs it alongside the
  `[would] FETCH ad` line.
- This file.

### Fixed
- `stream.sh`'s build-start message still claimed "compiles moq/moq-relay
  from source, can take a few minutes", stale since the Dockerfile switched
  to prebuilt binaries (2026-07-27). Corrected to reflect the real, much
  faster build.

## 2026-08-01

### Added
- Program Blackout Override (`0x18`) for CSAI: `csai/scte35.mjs` gained
  `buildProgramBlackoutOverrideSection()`, wired into `csai/ts-injector.mjs`
  via `--blackout-at`/`--blackout-length`/`--blackout-alt-upid` (now
  available on `--csai-mode`, not just `--sgai-mode`). Same
  `segmentation_type_id`/delivery-restriction-flags/UPID shape as SGAI's
  Event Timeline record, encoded as a real binary `splice_info_section`
  instead of JSON.
- `csai/scte35.ci-check.mjs`: byte-for-byte conformance test comparing
  `csai/scte35.mjs`'s `time_signal` + `segmentation_descriptor` encoder
  against `@astronautlabs/scte35` (independent implementation) across 6
  vectors (Break Start/End, max 33-bit PTS, both Program Blackout Override
  states). Found and worked around two `@astronautlabs/scte35` quirks:
  `spliceCommandType`/descriptor `tag` variant discriminators aren't
  auto-set on fresh construction, only on deserialize.
  Renamed from `csai/scte35.conformance.mjs`.
- `ssai/impression-tracker.ci-check.mjs`: verifies the full quartile-event
  sequence (start/first_quartile/midpoint/third_quartile/complete) across two
  consecutive `run-stream.sh` restart passes, asserting order and timing
  tolerance — not just substring presence. First automated SSAI-specific
  check in CI (previously only base/CSAI/SGAI were covered).
- README: "shared/linear vs per-session" SSAI trade-off table; "MoQ-native
  CSAI" section documenting an architectural idea (reuse SGAI's Event
  Timeline transport for CSAI, decision still client-side) — explicitly not
  implemented, noted as a possible future direction.
- CI: split the single `smoke-test-docker` job (five sequential steps) into
  `smoke-test-docker-build` (builds the image + synthetic clip once, shared
  via artifacts) plus one job per pipeline mode
  (`-base`/`-ssai`/`-ssai-abr`/`-csai`/`-sgai`), so each mode gets its own
  pass/fail check and a failure in one doesn't block the others.

### Changed
- Bumped `@moq/net` 0.2.0 → 0.2.1, `moq-cli` 0.9.3 → 0.9.4, `moq-relay`
  0.14.3 → 0.14.4. No breaking changes found (full `.d.ts` diff: only an
  additive `RemoteError` export). `@moq/msf` stayed at 0.2.0 (out of scope
  for that bump). `@moq/net` 0.2.2 was already out at the time; not taken.
- CI Node version 20 → 24 across all jobs.
- "ANSI/SCTE 35" → "SCTE 35-1" (the April 2026 renumbering — "Digital
  Program Insertion Cueing Message Part 1: Legacy Splice-Based and
  Time-Based Signaling") in `csai/scte35.mjs`'s header comment.

### Fixed
- CSAI/SGAI CI smoke tests were flaky on GitHub Actions' shared runners:
  CSAI polled `moq-cli`'s `verbatim.streamId` (populated only after internal
  PES-level analysis — confirmed to sometimes never appear within 60s) instead
  of the CUEI descriptor `ts-injector.mjs` writes immediately at container
  startup. SGAI used a fixed 20s sleep instead of polling, same risk for its
  `MEDIATIME` check. Switched CSAI to the descriptor (3s instead of 30s+) and
  SGAI to a poll-until-satisfied loop (up to 45s).
- `stream.sh`'s build-start message ("first build compiles moq/moq-relay
  from source, can take a few minutes"), stale since the Dockerfile switched
  to prebuilt binaries.

## 2026-07-29

### Added
- Real Media Timeline for SGAI: `sgai/media-timeline.mjs` subscribes to the
  actual content video track (never affecting playback), reads real
  Group/Object sequence numbers off the wire and the real `tfdt` from each
  fMP4 fragment, and publishes genuine `[mediaTimeMs, [group, object],
  wallClockMs]` entries on a co-published `mediatime` track (`packaging:
  "mediatimeline"`) — one per Group/keyframe. The Event Timeline's `depends`
  field now correctly points at `["mediatime"]` (a real track) instead of the
  content broadcast's name (never a valid track reference).
- `lib/fmp4.mjs`: shared fMP4 box-parsing helpers, extracted from
  `ssai/impression-tracker.mjs` so `sgai/media-timeline.mjs` could reuse them
  on discrete per-object buffers instead of a continuous byte stream.
- `%token%` URI-fragment substitution (`sgai/msf-uri.mjs` at the time, later
  moved to `lib/`) per draft-ietf-moq-msf's Variable Substitution mechanism:
  `--personalized-ads` templates ad upids, `sgai/debug-subscriber.mjs`
  resolves them from its own `--url`'s fragment.
- Program Blackout Override (`0x18`) for SGAI:
  `sgai/event-timeline.mjs`'s `programBlackoutOverride()`, scheduled via
  `--blackout-at`/`--blackout-length`/`--blackout-alt-upid` on
  `ad-decisioning-publisher.mjs`.
- `waitForAnnounced()` moved to `sgai/transport.mjs` as a shared export
  (previously duplicated in `debug-subscriber.mjs`).

### Fixed
- A zombie-process bug found while verifying the above against a live relay:
  an unbounded `fetch()` (no timeout) in the Media Timeline's catalog-lookup
  retry loop could hang forever if the content broadcast never appeared, and
  a declaration-order bug (`running` referenced before its `let` in an async
  IIFE that starts executing immediately) risked a TDZ crash. Fixed with
  `AbortSignal.timeout()` on the fetch and by declaring `running` earlier.

## 2026-07-27

### Changed
- Bumped `@moq/net`/`@moq/msf` 0.1.x → 0.2.0. `@moq/net` 0.2.0 split
  `Broadcast`/`Track` into `Producer`/`Consumer`/`Subscriber`/`Request`
  classes and changed `writeFrame()`'s signature (`{payload, timestamp}`
  instead of bare bytes) — migrated `sgai/ad-decisioning-publisher.mjs` and
  `sgai/debug-subscriber.mjs` accordingly.
- Dockerfile: `moq-cli`/`moq-relay` now downloaded as prebuilt Linux
  binaries from moq-dev/moq's GitHub releases instead of `cargo install`
  from source (5-8 minutes → seconds).

### Added
- Real CI smoke tests (`smoke-test-sgai`, `smoke-test-docker`) replacing
  lint-only CI — this is what would have caught
  `sgai/ad-decisioning-publisher.mjs` being accidentally deleted, which
  lint-only CI never noticed.

## 2026-07-17

### Added
- Initial MoQ streaming sandbox: `stream.sh`/`run-stream.sh`, Dockerfile,
  base/SSAI/CSAI/SGAI pipelines, `--abr-ladder`.
