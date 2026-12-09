# Contributing to moq-lab

Thanks for considering a contribution. This is a small, self-contained
sandbox, so the bar is: keep it simple, keep it self-contained, and keep the
docs in sync with what the code actually does.

## Getting set up

- Podman installed via the [official
  installer](https://podman.io/docs/installation), not Homebrew (Podman's own
  docs advise against `brew install podman` — community-maintained, stability
  not guaranteed). `stream.sh` sets up the `podman machine` for you on macOS
  on first use, so there's nothing else to do by hand.
- **Linux or macOS.** `stream.sh`/`run-stream.sh` are bash, with no native
  Windows support; on Windows, work inside WSL2, where this repo behaves the
  same as on Linux. CI only runs on Linux (`ubuntu-26.04`, pinned on purpose).
- Node.js >=20 — only needed to edit the code: to run the unit tests, the
  CI checks, `sgai/debug-subscriber.mjs`, or to get your editor's
  IntelliSense. Run `pnpm install` once (`pnpm` ships via `corepack`, bundled
  with Node.js); this also applies `patches/@moq__msf.patch`, an upstream
  packaging fix. Running the sandbox, in any mode, never needs Node.js on
  your host.
- No other host dependencies. `ffmpeg`, `moq`, `moq-relay`, Node.js, and the
  npm packages of `sgai/` all live inside the Podman image built by
  `stream.sh`.

Try the sandbox before changing it, so you have a baseline to compare against:

```bash
./stream.sh bbb                    # single rendition, no ads
./stream.sh bbb --abr-ladder       # ABR ladder
./stream.sh bbb --ssai-mode        # requires assets/ad.mp4
./stream.sh bbb --csai-mode
./stream.sh bbb --sgai-mode        # requires assets/ad.mp4
./stream.sh --source https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8   # HLS from a URL
```

## Project layout

See [docs/architecture.md](docs/architecture.md#project-layout) for the full breakdown of what runs
inside Podman (`run-stream.sh`, `lib/`, `ssai/`, `csai/`, `sgai/`) versus on
the host (`stream.sh`, and the optional `sgai/debug-subscriber.mjs`). `dashboard/` is the exception to the no-build-step
rule below: it's a React + Vite app with its own `package.json`, built in
its own `Containerfile` stage. Its container-side half
(`dashboard/server/`) is plain `.mjs` like everything else.

## Making changes

- **Keep it self-contained.** Nothing in this repo should end up depending on
  paths, tools, or state outside it.
- **Match the existing style.** Bash scripts use `set -euo pipefail` and
  `>&2` for diagnostics; `.mjs` files are plain ESM with no build step, no
  TypeScript, no bundler.
- **Comments explain *why*, not *what*.** Only add one where the reasoning
  isn't obvious from the code itself (a workaround, a non-obvious ordering
  constraint, a protocol detail) — see the existing files for the tone to
  match. Don't add comments that restate what the next line does.
- **No new dependencies without a reason.** `sgai/`'s `package.json` is
  intentionally minimal (`@moq/net`, `@moq/msf`, `ws`, `zod`). Its
  `dependencies` are copied into the image, so each one makes the image
  bigger; tools only CI or tests need go in `devDependencies`. If a change
  needs a new package, explain why in the PR description.
- **Bump pinned versions together.** `moq-cli`/`moq-relay` (`Containerfile`) and
  `@moq/net`/`@moq/msf` (`package.json`, and `@moq/net` again in
  `dashboard/package.json`, next to `@moq/watch` and `@moq/publish`) are
  pinned on purpose. They move
  fast and have shipped breaking changes between minor versions before —
  bump both sides deliberately and re-run the smoke tests, not just
  `npm outdated`. The `moq-relay` version is set in two places: the
  `Containerfile` and `MOQ_RELAY_VERSION` at the top of
  `.github/workflows/ci.yml`. Change both, so CI tests the same relay that
  the sandbox uses. CI's `lint` job fails if these copies don't match.

  You don't need to watch upstream yourself. Every Monday,
  `.github/workflows/upstream-check.yml` compares these pins with the newest
  releases and opens (or updates) an issue called "Upstream MoQ updates
  available" when one is behind. It closes the issue again once all pins are
  up to date. Dependabot (`.github/dependabot.yml`) opens weekly PRs for the
  GitHub Actions and the other npm packages. It skips `@moq/*` on purpose.
- **Update the docs page in the same PR.** Behavior changes (new flags, new
  broadcast names, changed defaults) must be reflected in the relevant page
  in `docs/` (one page per topic), and in `docs/flags.md` for a new flag.
  Keep `README.md` short: add a line to its tables or links only for a new
  feature. `node --test` checks that relative links and `#anchors` in every
  Markdown file still work (`test/docs-links.test.mjs`).
- **Update CHANGELOG.md in the same PR.** Every dependency bump and every
  user-visible change (new flag, new file, behavior fix) gets an entry —
  see CHANGELOG.md's own header for what a good entry looks like.

## Testing your change

Unit tests for the pure modules live in `test/`. They run in a few seconds,
with no Podman and no `pnpm install`:

```bash
node --test 'test/*.test.mjs'   # or: pnpm test
```

Add a test there when you change code that has no I/O (encoders, parsers,
small helpers).

CI also runs a set of smoke tests end to end on every push/PR (see
`.github/workflows/ci.yml`): `smoke-test-sgai` drives
`ad-decisioning-publisher.mjs` against a real relay and checks the Event
Timeline, blackout, and `%token%` templating a subscriber receives (no
Podman, so no real content broadcast — the Media Timeline needs one, see
below; the ad publishes fail on purpose, which checks that this doesn't stop
the signaling). It also checks that no event is lost between the publisher and the
subscriber (`sgai/event-delivery.ci-check.mjs`). `smoke-test-podman-build` builds the actual sandbox image and the
synthetic test clip once, sharing both via artifacts with one job per
pipeline mode (`smoke-test-podman-base`, `-auth`, `-netem`, `-ssai`, `-ssai-abr`,
`-csai`, `-sgai`, `-dashboard`) — split out so each mode gets its own pass/fail check instead of
one job with five sequential steps, and a failure in one doesn't block the
others from reporting. Together they check the relay's HTTP API (broadcast
announced, catalog shape, SCTE-35 track present, real Media Timeline entries
flowing, impression-tracker quartile events in the right order with
plausible timing across a pass restart). If you add or rename a
`smoke-test-podman-*` job, update any branch protection rule that names the
old check. Neither this nor `smoke-test-sgai` replaces manual testing of a
real video or real playback — they check the pipes are wired correctly, not
that the stream looks right. Before opening a PR:

1. Run the mode(s) your change affects (see commands above) and confirm the
   stream plays and terminates cleanly on `Ctrl+C`.
2. For `ssai`/`csai`/`sgai` changes, check the relevant log lines (impression
   tracker events, SCTE-35 cues, or Event Timeline records) match what you'd
   expect from your change.
3. If you changed `stream.sh` or `run-stream.sh`, run the real script end to
   end, as CI's `smoke-test-stream-sh` job does (see below).
4. Run the same checks CI runs, locally:

   ```bash
   shellcheck stream.sh run-stream.sh
   node --test 'test/*.test.mjs'
   find . -name node_modules -prune -o -name '*.mjs' -print | xargs -n1 node --check
   pnpm lint
   ```

### Test `stream.sh` end to end

`test/stream-sh-smoke.sh CASE` runs the real `./stream.sh` in the background,
checks the main endpoint of one mode, then stops it with `SIGINT` (what
`Ctrl+C` sends) and checks that it exits cleanly and leaves no container
behind. CASE is `dashboard`, `cluster`, `compare-hls`, `dvr`, `live`, or
`sgai`. CI runs every case in the `smoke-test-stream-sh` job.

It needs `assets/ci-test.mp4` (and `assets/ad.mp4` for `sgai`). A short
synthetic clip is enough, made the same way CI makes it (never commit media):

```bash
ffmpeg -f lavfi -i "testsrc=size=320x240:rate=15:duration=6" \
  -f lavfi -i "sine=frequency=1000:duration=6" \
  -c:v libx264 -preset ultrafast -pix_fmt yuv420p -c:a aac -shortest assets/ci-test.mp4
cp assets/ci-test.mp4 assets/ad.mp4
```

So that a test run does not clash with a normal `./stream.sh` on your machine,
give it its own image tag and its own ports:

- `MOQ_LAB_IMAGE=moq-lab-e2e`: build and run your own tag, not `moq-lab`.
  Add `MOQ_LAB_NO_BUILD=1` to reuse it without a new build.
- The test uses port 14443 for the relay (14444 and 14445 for the cluster
  edges), 18090 for the dashboard, 11935 for RTMP and 19090 for SRT. Change them
  with `SMOKE_PORT`, `SMOKE_DASHBOARD_PORT`, `SMOKE_RTMP_PORT`, and
  `SMOKE_SRT_PORT`.

```bash
podman build -t moq-lab-e2e .
for c in dashboard cluster compare-hls dvr live sgai; do
  MOQ_LAB_IMAGE=moq-lab-e2e MOQ_LAB_NO_BUILD=1 test/stream-sh-smoke.sh "$c"
done
podman rmi moq-lab-e2e   # when you are done
```

The `live` case pushes a test pattern over RTMP with your `ffmpeg`, or with
the image's own `ffmpeg` (`--network host`, Linux only) if you have none.

### Lint and type check

`pnpm lint` runs two fast checks (a few seconds, after `pnpm install`):

- **[Biome](https://biomejs.dev/) in lint mode only.** It checks all `.mjs`,
  `.js` and `.jsx` files, the dashboard included. It does not format code:
  the formatter is off in `biome.json`, so please do not run `biome format`
  or `biome check --write` on the whole repo. The rules are Biome's
  `recommended` set, with one rule off: `noUnusedFunctionParameters`, because
  handlers keep their usual `(req, res)` shape even when `req` is not used.
  For a finding that is on purpose, add a
  `// biome-ignore lint/<group>/<rule>: <why>` comment on the line before,
  and say why.
- **`tsc -p .` with `checkJs`.** TypeScript checks the plain `.mjs` files
  (`lib/`, `dashboard/server/`, `sgai/`, `ssai/`, `csai/`; see
  `tsconfig.json`). There are no `.ts` files and nothing is emitted, so there
  is still no build step. `strict` is off: the check finds wrong calls and
  missing properties, not missing types. When it can't guess a type (often a
  destructured `{ ... } = {}` parameter), add a short JSDoc `@param` instead
  of rewriting the code. The dashboard's React code is not type checked: it
  would need React types and gives hundreds of findings; Biome still lints it.

### `*.ci-check.mjs` scripts

A few checks are too involved for an inline `run:` step in
`ci.yml` (byte-level comparisons, ordering/timing assertions across a live
container's logs) and live as standalone scripts instead — e.g.
`csai/scte35.ci-check.mjs`, `ssai/impression-tracker.ci-check.mjs`,
`sgai/event-delivery.ci-check.mjs`. They're
test-only: nothing in `Containerfile` or `run-stream.sh` imports them, they
exist purely to be invoked from a CI step. The `*.ci-check.mjs` suffix marks
that at a glance; they live next to the module they check rather than in a
separate `test/` directory, matching how `ssai/`, `csai/`, and `sgai/` each
already keep their own code together. Follow the same convention for new
CI-only verification scripts.

The smoke-test jobs can also be run locally — see their steps in
   `.github/workflows/ci.yml` for the exact commands.

## Releasing

Releases use [semver](https://semver.org/) tags: `vX.Y.Z`. Only the
maintainer cuts a release. Until then, every change goes under
`## Unreleased` in CHANGELOG.md, as usual.

1. In a normal PR to `main`:
   - rename `## Unreleased` in CHANGELOG.md to `## X.Y.Z - YYYY-MM-DD`
     (today's date), and add a new empty `## Unreleased` above it;
   - set `"version": "X.Y.Z"` in `package.json`.
2. After the PR is merged, tag the merge commit and push only the tag:

   ```bash
   git checkout main && git pull
   git tag -a vX.Y.Z -m "vX.Y.Z"
   git push origin vX.Y.Z
   ```

The tag starts `.github/workflows/release.yml`. It:

- fails if the tag is not `v` + the `package.json` version, or if
  CHANGELOG.md has no `## X.Y.Z` section;
- builds the image for linux/amd64 and linux/arm64 and pushes it to
  `ghcr.io/pzanella/moq-lab:X.Y.Z` and `ghcr.io/pzanella/moq-lab:latest`;
- creates the GitHub release `vX.Y.Z`, with that CHANGELOG section as notes.

It needs no secrets: `GITHUB_TOKEN` can push to this repo's packages. After
the first release, check that the package on ghcr.io is public (package
settings), so `podman pull` works without a login.

To test the workflow without publishing, run it by hand from the Actions tab
(or `gh workflow run release.yml --ref <branch>`). `dry_run` is on by
default: it runs the checks and the multi-arch build, and pushes nothing. A
run on a branch never publishes, even with `dry_run` off. A PR that changes
`release.yml` also runs it as a dry run.

If a release run fails after the tag is pushed, fix the problem in a new PR,
then delete the tag (`git push origin :vX.Y.Z`, `git tag -d vX.Y.Z`) and tag
again.

## Submitting a PR

- One logical change per PR; keep unrelated cleanup out of it.
- Describe *what* changed and *why* — if it fixes a bug, describe the
  symptom you saw and how you confirmed the fix.
- Note which mode(s) you tested (see above) and what you ran.
- CI (lint + the smoke-test jobs) must pass.

By contributing, you agree your contribution is licensed under this repo's
[MIT license](LICENSE).
