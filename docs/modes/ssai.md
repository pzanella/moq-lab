# SSAI: Server-Side Ad Insertion

## Run it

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

`--ssai-mode`, `--csai-mode`, and `--sgai-mode` are mutually exclusive — each
uses a different pipeline.

## How it works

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
implemented here. SGAI's `--personalized-ads`/`%token%` mechanism ([SGAI](sgai.md))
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
