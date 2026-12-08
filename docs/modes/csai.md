# CSAI: SCTE-35 signaling

## Run it

No `assets/ad.mp4` needed — no ad video is interleaved. The content stream
plays continuously (single rendition or `--abr-ladder`); a SCTE-35 Break
Start/Break End track is added alongside it for a client to subscribe to and
act on. See [How it works](#how-it-works) for details.

```bash
# CSAI with default settings (a break every 30s, 6s between Start and End)
./stream.sh bbb --csai-mode

# Custom cadence: a break every 60s, lasting 10s
./stream.sh bbb --csai-mode --ad-break-every 60 --ad-break-length 10

# CSAI + ABR ladder
./stream.sh bbb --csai-mode --abr-ladder
```

`--ssai-mode`, `--csai-mode`, and `--sgai-mode` are mutually exclusive — each
uses a different pipeline.

## How it works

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

## Regional blackout

`--blackout-at N` (CSAI or SGAI) fires a one-shot **Program Blackout
Override** cue `N` seconds into the run, followed `--blackout-length` seconds
later (default `10`) by a restore cue. In CSAI this is the same
`segmentation_type_id: 0x18` descriptor as SGAI's Event Timeline record ([SGAI's
"Regional blackout"](sgai.md#regional-blackout)) — same delivery/blackout flags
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

## MoQ-native CSAI (architectural idea, not implemented)

Everything above still round-trips SCTE-35 through the same binary
`splice_info_section` encoding a legacy MPEG-TS/broadcast pipeline expects —
that's the point of CSAI (its whole premise is decisioning happens
client-side, but the *signal* stays in the format an existing SCTE-35-aware
client already parses). A MoQ-native variant of CSAI is a different idea,
not built here: reuse SGAI's transport — the same `org.scte.scte35.v1` JSON
Event Timeline track, `@moq/msf` catalog, and Media Timeline
([SGAI](sgai.md)) — but leave the ad-break/blackout *decision* to the client
instead of an affiliate headend acting on it server-side. That would collapse
CSAI and SGAI into one signaling transport differing only in who
decides (client vs. server-guided), at the cost of losing CSAI's actual
purpose here: exercising the legacy binary SCTE-35 path end to end. Noted as
a possible future direction, not a gap in the current sandbox.

## A note on SCTE 35-2

Everything in this repo (CSAI's binary encoder, SGAI's `org.scte.scte35.v1`
JSON records) implements **SCTE 35-1** ("Legacy Splice-Based and Time-Based
Signaling", the April 2026 renumbering of the original SCTE-35). SCTE has
since published **SCTE 35-2** ("Event-Based Signaling"), a
`EventDescriptor`/PTP-based-`TimeDescriptor` model positioned as SCTE 35-1's
replacement rather than a companion spec. It isn't implemented here: the spec
sits behind SCTE's member paywall, so there's no bit-level definition to
conform to. Noted as a known gap, not a decision — worth revisiting if the
spec becomes accessible.
