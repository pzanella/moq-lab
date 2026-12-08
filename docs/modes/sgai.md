# SGAI: Event Timeline signaling

## Run it

Requires `assets/ad.mp4` to exist. Everything runs in the container — see
[How it works](#how-it-works) for details.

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
always uses the file's real duration (see [What runs
where](#what-runs-where)).

`--ssai-mode`, `--csai-mode`, and `--sgai-mode` are mutually exclusive — each
uses a different pipeline.

## How it works

`--ssai-mode` ([SSAI](ssai.md)) *splices* the ad into the content's media stream —
server-side, one track. `--sgai-mode` is a different mode that instead
publishes content, ad, and ad-decisioning signaling as three **independent**
MoQ broadcasts: content plays unmodified and continuously, the ad is
published only on demand for the duration of each break, and a signaling
track carries `org.scte.scte35.v1`-shaped Event Timeline records for a
subscriber to act on — no server-side splicing, no MPEG-TS/SCTE-35 binary
encoding (contrast with [CSAI](csai.md)): the records are already
decoded JSON.

This is the only mode with npm dependencies — declared in this repo's own
`package.json` (see ["Project layout"](../architecture.md#project-layout)). The `Containerfile` installs
them into the image, so there is nothing to install on your host.

## What runs where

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

## Media Timeline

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

## Regional blackout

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

## MOQ URL format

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

## Ad personalization (`%token%` substitution)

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

## Ad creative signaling (draft-riedl)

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

## Inspect it in isolation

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
player's `moq.url` config in [Getting started](../getting-started.md#broadcast-names) correctly uses `https://`.

**With `--auth` or `--auth-key`:** add `?jwt=<viewer token>` (printed by
`stream.sh` at startup) to the `curl` URLs and to `--url`. Put it before the
`#token=...` fragment:
`--url "http://localhost:4443/?jwt=<viewer token>#token=XYZ789"`.

**A player that acts on it**: start the stream with `--sgai-mode
--dashboard` and open the dashboard. Its **Player** card reads the events
broadcast and switches between the content and ad broadcasts, as described
in the [Dashboard](../dashboard.md) page. `sgai/debug-subscriber.mjs` above
only logs what a player would do.
