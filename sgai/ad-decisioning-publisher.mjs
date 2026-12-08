#!/usr/bin/env node
// The "MOQ Ad Decisioning Publisher" from the SGAI-over-MOQ architecture.
//
// Runs inside the sandbox container: run-stream.sh starts it with --sgai-mode.
// Connects to the relay and publishes a third, independent
// broadcast carrying an org.scte.scte35.v1 Event Timeline: SCTE-35-shaped
// JSON records signaling when to switch between the content and ad
// broadcasts. Ad-break timing is schedule-based (ad-break-every / ad-break-length),
// not derived from parsing media timestamps.
//
// It also owns the ad broadcast's lifecycle: at the start of every ad break it
// starts a fresh, single-shot `ffmpeg | moq import` (see sgai/ad-publish.mjs),
// so the ad always starts at its own frame 0 instead of wherever a
// continuously-looping stream happened to be when the break began.
//
// It also observes the real content track to publish a Media Timeline (see
// sgai/media-timeline.mjs) and, optionally, a one-shot regional-blackout demo
// (Program Blackout Override) and %token%-templated ad upids (see
// lib/msf-uri.mjs).
//
// Next to the SCTE-35 track it publishes a sibling "creatives" track with ad
// creative signaling per draft-riedl-moq-ad-creative-signaling-00: one SVTA
// 2053-1 pod record per ad break (creative id, duration, tracking URLs), at the
// same media time as the break's Ad Start. The tracking URLs point at the
// dashboard's beacon sink (GET /beacon/<event>, dashboard/server/server.mjs).
//
// Usage:
//   node ad-decisioning-publisher.mjs --url http://127.0.0.1:4443/ \
//     --content-broadcast bbb.hang --ad-broadcast bbb-ad.hang \
//     --events-broadcast bbb-events --ad-break-every 30 --ad-break-length 15 \
//     --ad-file /tmp/ad_normalized.mp4 \
//     [--blackout-at 45] [--blackout-length 10] [--blackout-alt-upid moqt://localhost/alt.hang] \
//     [--upid-token-template true] [--beacon-base http://localhost:8080/beacon]
//
// On a relay started with stream.sh --auth/--auth-key, add a publish token to --url:
// --url "http://127.0.0.1:4443/?jwt=<token>". The ad publishes use the same URL.
import { spawn } from "node:child_process";
import { adPublishArgs, cycleAdBroadcast } from "./ad-publish.mjs";
import * as Msf from "@moq/msf";
import { CATALOG_TRACK_NAME, connectRelay, Moq, waitForAnnounced, waitForBroadcast } from "./transport.mjs";
import {
    placementOpportunityStart,
    placementOpportunityEnd,
    adStart,
    adEnd,
    programBlackoutOverride,
    SEGMENTATION_TYPE_NAMES,
} from "./event-timeline.mjs";
import { resolveVideoTiming, mediaTimelineEntry } from "./media-timeline.mjs";
import { buildUri } from "../lib/msf-uri.mjs";
import { AD_CREATIVE_EVENT_TYPE, adCreativePodRecord } from "../lib/ad-tracking.mjs";
import { parseArgs } from "../lib/cli.mjs";
import { createLogger } from "../lib/log.mjs";

const log = createLogger("ad-decisioning");

function fail(msg) {
    console.error(`[ad-decisioning] ${msg}`);
    process.exit(1);
}

const args = parseArgs(process.argv.slice(2));
const url = args.url;
const contentBroadcast = args["content-broadcast"];
const adBroadcast = args["ad-broadcast"];
const eventsBroadcast = args["events-broadcast"];
const adBreakEvery = Number(args["ad-break-every"] ?? 30);
const adBreakLength = Number(args["ad-break-length"]);
const adFile = args["ad-file"] ?? "/tmp/ad_normalized.mp4";
// Optional regional-blackout demo (SGAI-over-MOQ spec section 4.2): fires once,
// blackoutAt seconds into the run, restoring after blackoutLength seconds.
const blackoutAt = args["blackout-at"] !== undefined ? Number(args["blackout-at"]) : null;
const blackoutLength = Number(args["blackout-length"] ?? 10);
const blackoutAltUpid = args["blackout-alt-upid"] ?? buildUri({ endpoint: "moqt://localhost", namespace: "blackout-alt-content.hang" });
// Optional demo of draft-ietf-moq-msf's URI-fragment %variable% substitution:
// appends a %token%-templated query param to the ad upid_uri, for a subscriber
// (see debug-subscriber.mjs's --token) to resolve client-side.
const upidTokenTemplate = args["upid-token-template"] === "true";
// Base of the tracking URLs in the creative records. The browser requests them, so
// they must be reachable from the host: stream.sh publishes the dashboard on the
// same port inside and outside the container, and passes it in this variable.
const beaconBase = args["beacon-base"] ?? `http://localhost:${process.env.MOQ_LAB_DASHBOARD_PORT || 8080}/beacon`;

for (const [flag, value] of [
    ["--url", url],
    ["--content-broadcast", contentBroadcast],
    ["--ad-broadcast", adBroadcast],
    ["--events-broadcast", eventsBroadcast],
]) {
    if (!value) fail(`missing required ${flag}`);
}
if (!Number.isFinite(adBreakEvery) || adBreakEvery <= 0) fail("--ad-break-every must be a positive number");
if (!Number.isFinite(adBreakLength) || adBreakLength <= 0) fail("--ad-break-length must be a positive number");
if (blackoutAt !== null && (!Number.isFinite(blackoutAt) || blackoutAt < 0)) fail("--blackout-at must be a non-negative number");
if (blackoutAt !== null && (!Number.isFinite(blackoutLength) || blackoutLength <= 0)) fail("--blackout-length must be a positive number");

const cycleSecs = adBreakEvery + adBreakLength;

// A subscriber resolves the actual broadcast to fetch from this URI, per the
// SCTE-35 upid_uri's real purpose: pointing at where to fetch *this* specific
// ad. `ns=` carries the per-cycle broadcast name (see buildUri() in
// lib/msf-uri.mjs); `t=` is omitted since moq-cli only assigns the ad
// broadcast's actual track name once it starts publishing, not something
// known here in advance. With --upid-token-template, a %token% placeholder
// rides along in the query string for a subscriber to resolve -- orthogonal
// to the per-cycle broadcast name, which solves a different problem (safe
// reuse across kill+restart, not personalization).
function adUpidUri(cycle) {
    const base = buildUri({ endpoint: "moqt://localhost", namespace: cycleAdBroadcast(adBroadcast, cycle) });
    return upidTokenTemplate ? `${base}&tok=%token%` : base;
}

// Declared early -- the Media Timeline observer below (an async IIFE that
// starts running immediately, well before the ad-break loop further down)
// checks this in its own loops so a shutdown signal can actually stop it
// instead of leaving a zombie process behind.
let running = true;
const shutdown = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
        running = false;
        shutdown.abort();
        stopAd();
    });
}

// `publish` holds what this script announces (the events broadcast); `consume`
// receives what it reads from the relay (the content and ad broadcasts).
const published = new Moq.Origin.Producer();
const consumed = new Moq.Origin.Producer();
const conn = await connectRelay(url, { publish: published.consume(), consume: consumed });
log(`connected to ${url}`);

const broadcast = published.createBroadcast(Moq.Path.from(eventsBroadcast));
broadcast.announce();

// MSF (draft-ietf-moq-msf-01) catalog: "eventtimeline"/"mediatimeline" are real,
// schema-validated packaging values (see @moq/msf's PackagingSchema), unlike the
// ad-hoc JSON this used to write. `role` is omitted -- it's a separate
// video/audio/caption/... enum, and the draft's own timeline-track examples leave
// it unset. `depends`, `mimetype`, and `eventType` aren't modeled by @moq/msf yet
// (its TrackSchema doesn't declare them), so they ride along on the wire via
// Msf.encode()'s plain object spread but would be stripped by a strict
// Msf.decode() -- read raw by debug-subscriber.mjs for now. Hence the `any` cast:
// the type check would reject these fields too.
//
// "events" depends on "mediatime", a real co-published track (see below) --
// not the content broadcast's name, which was never a valid track reference.
const catalogBytes = Msf.encode(/** @type {any} */ ({
    tracks: [
        {
            name: "events",
            namespace: eventsBroadcast,
            packaging: "eventtimeline",
            mimetype: "application/json",
            depends: ["mediatime"],
            eventType: "org.scte.scte35.v1",
            isLive: true,
        },
        {
            name: "mediatime",
            namespace: eventsBroadcast,
            packaging: "mediatimeline",
            mimetype: "application/json",
            isLive: true,
        },
        // Ad creative signaling (draft-riedl-moq-ad-creative-signaling-00 section 3):
        // a sibling Event Timeline track, never mixed into the SCTE-35 one, that
        // indexes the same media track.
        {
            name: "creatives",
            namespace: eventsBroadcast,
            packaging: "eventtimeline",
            mimetype: "application/json",
            depends: ["mediatime"],
            eventType: AD_CREATIVE_EVENT_TYPE,
            isLive: true,
        },
    ],
}));

// Tracks are created up front, and @moq/net serves every subscriber from them: a new
// subscriber starts at the newest group, from its first frame. The catalog is one group
// that stays open for the whole run. The catalog has no presentation time of its own,
// so Timestamp.now() is the right timestamp for a control-plane payload like this one.
const catalogGroup = broadcast.createTrack(CATALOG_TRACK_NAME).appendGroup();
catalogGroup.writeFrame({ payload: catalogBytes, timestamp: Moq.Time.Timestamp.now() });

const eventsTrack = broadcast.createTrack("events");
const mediaTimeTrack = broadcast.createTrack("mediatime");
const creativesTrack = broadcast.createTrack("creatives");

// One group per ad-break cycle, and each event is one frame in it. A group is one QUIC
// stream, so its frames arrive complete and in order. With one group per event, two events
// written close together were two groups, and a subscriber that already had the newer one
// could drop the older one if its frame had not arrived yet. This also keeps adStart before
// placementOpportunityStart (see the ad-break loop). A subscriber that joins in the middle
// of a cycle starts at that cycle's group, so it also gets the events it missed, for
// example the Ad Start of a break that is already running.
//
// The next group opens at the first event of the next cycle, not when the cycle starts:
// the last events of a cycle then have adBreakEvery seconds to arrive before a newer
// group exists.
let eventsCycle = 0;
let eventsGroup = null;
let eventsGroupCycle = null;

function startEventsCycle(cycle) {
    eventsCycle = cycle;
}

function emit(record) {
    if (eventsGroupCycle !== eventsCycle) {
        eventsGroup?.close();
        eventsGroup = eventsTrack.appendGroup();
        eventsGroupCycle = eventsCycle;
    }
    eventsGroup.writeJson(record);
    const name = SEGMENTATION_TYPE_NAMES[record.data.segmentation_type_id] ?? record.data.segmentation_type_id;
    log(`emit ${name} (event_id=${record.data.segmentation_event_id}, m=${record.m})`);
}

// One group per ad break on the creatives track too, holding that break's single pod
// record. The group stays open until the next break's record, so a subscriber that
// joins late still gets the creative of the current break.
let creativesGroup = null;

function emitCreative(record) {
    creativesGroup?.close();
    creativesGroup = creativesTrack.appendGroup();
    creativesGroup.writeJson(record);
    const [pod] = record.data.payload;
    const [slot] = pod.slots;
    // event-delivery.ci-check.mjs matches this line with debug-subscriber.mjs's
    // "RECV creative pod <id> (m=Mms)", so every creative record is checked too.
    log(`emit creative pod ${pod.id} (m=${record.m})`);
    log(
        `  creative ${slot.identifiers[0].value} duration=${slot.duration}s ` +
            `tracking=${[...slot.tracking, ...pod.tracking].map((t) => t.type).join(",")} beacon=${beaconBase}`,
    );
}

function emitMediaTimelineEntry(entry) {
    mediaTimeTrack.writeJson(entry);
}

// Media Timeline: observes the real content broadcast (subscribing never affects
// its playback) to publish genuine [mediaTimeMs, [group, object], wallClockMs]
// entries -- one per Group (object 0, i.e. each keyframe/GOP), matching the
// spec's own illustrative sampling cadence. This is the only part of this
// script that reads real media timestamps instead of working off the
// ad-break wall-clock schedule.
//
// Simplification: this lives on the events broadcast (co-published with the
// Event Timeline, both under eventsBroadcast) rather than on the Media
// Publisher's own broadcast as the architecture slides show -- this sandbox's
// content publish is `moq import fmp4` (an off-the-shelf binary this repo
// doesn't control), not something we can attach an extra track to directly.
(async () => {
    let timing;
    while (running) {
        try {
            timing = await resolveVideoTiming(url, contentBroadcast);
            break;
        } catch (err) {
            log(`waiting for '${contentBroadcast}' catalog (${err.message})...`);
            await new Promise((resolve) => setTimeout(resolve, 500));
        }
    }
    if (!running) return;
    log(
        `observing '${contentBroadcast}/${timing.trackName}' for the Media Timeline ` +
            `(videoTrackId=${timing.videoTrackId}, timescale=${timing.timescale})`,
    );

    const content = await waitForBroadcast(consumed, contentBroadcast, { signal: shutdown.signal });
    if (!content) return;
    const contentTrack = content.track(timing.trackName).subscribe({ priority: 0 }).ordered();

    while (running) {
        const object = await contentTrack.readFrame();
        if (!object) {
            log("content track closed; Media Timeline stopped");
            return;
        }
        if (object.frame !== 0) continue; // one entry per Group (keyframe), not per frame
        const entry = mediaTimelineEntry(object, timing.videoTrackId, timing.timescale);
        if (entry) emitMediaTimelineEntry(entry);
    }
})();

// Starts a single playthrough of the ad, from its own frame 0, publishing under this cycle's
// own unique broadcast name. ffmpeg and moq run as two child processes joined by a pipe, so
// they can be stopped directly. Their output is ignored, like before: ffmpeg runs with
// -v quiet, and moq's own log would only repeat what this script already logs.
let adProcs = [];

function publishAdOnce(broadcastName) {
    const argv = adPublishArgs({ adFile, relayUrl: url, broadcast: broadcastName });
    const ffmpeg = spawn("ffmpeg", argv.ffmpeg, { stdio: ["ignore", "pipe", "ignore"] });
    const moq = spawn("moq", argv.moq, { stdio: ["pipe", "ignore", "ignore"] });
    ffmpeg.stdout.pipe(moq.stdin);
    // Without these handlers, a missing binary or a closed pipe would crash this script
    // and stop all signaling, not only this ad.
    for (const [name, proc] of /** @type {const} */ ([["ffmpeg", ffmpeg], ["moq", moq]])) {
        proc.on("error", (err) => log(`ad publish: ${name} failed: ${err.message}`));
    }
    moq.stdin.on("error", () => {});
    adProcs = [ffmpeg, moq];
}

// ffmpeg exits on its own once the file reaches EOF, but moq doesn't close its relay
// connection on stdin EOF -- it lingers until the relay's own idle timeout. Since every ad break
// uses its own unique broadcast name (see cycleAdBroadcast()), a lingering old session can never
// be confused with a new one, so this is purely resource hygiene (freeing CPU and the relay's
// connection slot), not a correctness requirement -- no need to wait for it.
function stopAd() {
    for (const proc of adProcs) {
        if (proc.exitCode === null && proc.signalCode === null) proc.kill();
    }
    adProcs = [];
}

log(`schedule: ${adBreakEvery}s content -> ${adBreakLength}s ad, repeating. events broadcast: '${eventsBroadcast}'`);

const startedAt = Date.now();
async function sleepUntil(targetMs) {
    const delay = targetMs - (Date.now() - startedAt);
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
}

// Regional blackout demo (SGAI-over-MOQ spec section 4.2): a one-shot
// Program Blackout Override at blackoutAt, restored at blackoutAt+blackoutLength.
// Runs concurrently with the ad-break loop below, sharing the same startedAt
// epoch and running flag -- independent of the ad-break schedule/event ids.
if (blackoutAt !== null) {
    const BLACKOUT_EVENT_ID = 5000;
    (async () => {
        await sleepUntil(blackoutAt * 1000);
        if (!running) return;
        emit(programBlackoutOverride(blackoutAt * 1000, BLACKOUT_EVENT_ID, { blackedOut: true, alternateUpid: blackoutAltUpid }));
        await sleepUntil((blackoutAt + blackoutLength) * 1000);
        if (!running) return;
        emit(programBlackoutOverride((blackoutAt + blackoutLength) * 1000, BLACKOUT_EVENT_ID, { blackedOut: false }));
    })();
}

let cycle = 0;
while (running) {
    const poEventId = 1000 + cycle;
    const adEventId = 2000 + cycle;
    const breakStartMs = cycle * cycleSecs * 1000 + adBreakEvery * 1000;
    const breakEndMs = breakStartMs + adBreakLength * 1000;

    const cycleAdBroadcastName = cycleAdBroadcast(adBroadcast, cycle);
    startEventsCycle(cycle);

    // The creative record goes out at the start of the cycle, adBreakEvery seconds
    // before the splice: the draft (section 5.3) asks for at least one full Group of
    // lead, so the tracking table is on the device before the first ad frame. Its m
    // is the break's own m, the same as the Ad Start below (section 5.2). The media
    // location of the ad stays in that Ad Start's upid; SVTA 2053-1 has no field for
    // a MoQ broadcast.
    emitCreative(
        adCreativePodRecord(breakStartMs, {
            podId: `po-${poEventId}`,
            creativeId: `ad-${adEventId}`,
            durationSec: adBreakLength,
            beaconBase,
        }),
    );

    await sleepUntil(breakStartMs);
    if (!running) break;
    publishAdOnce(cycleAdBroadcastName);
    // adStart's segmentation_upid_uri points a subscriber at cycleAdBroadcastName, so emitting it
    // before that broadcast is actually announced on the relay is a real race, not just a
    // theoretical one: publishAdOnce() above only *launches* (detached, fire-and-forget) the
    // ffmpeg | moq import -- moq still has to start, open its own connection to the relay, and get its ANNOUNCE processed before the broadcast
    // exists on the wire. A subscriber that reacts to adStart by immediately FETCHing gets nothing
    // if it wins that race, which it reliably does on a cold container (first ad break of a run,
    // before the ffmpeg/moq binaries are warm in the page cache) -- later breaks are usually
    // fast enough to not notice, which is why this only shows up on the very first break. Waiting
    // for the relay's own ANNOUNCE (the same primitive the Media Timeline observer above uses for
    // the content broadcast) makes the guarantee real instead of incidental.
    // Capped rather than an unbounded wait: if the ad publish above never results in an
    // ANNOUNCE (e.g. the ffmpeg/moq chain failed outright), waitForAnnounced()
    // would otherwise never resolve, freezing every subsequent ad
    // break behind this one. The cap is generous relative to cold-start latency
    // but still bounded by the break's own length, so a stuck wait can't outlast its break.
    const ANNOUNCE_WAIT_CAP_MS = Math.min(8000, adBreakLength * 1000);
    const adAnnounced = await waitForAnnounced(consumed, cycleAdBroadcastName, {
        signal: shutdown.signal,
        timeoutMs: ANNOUNCE_WAIT_CAP_MS,
    });
    if (!running) break;
    if (!adAnnounced) log(`WARNING: '${cycleAdBroadcastName}' was not announced within ${ANNOUNCE_WAIT_CAP_MS}ms; emitting adStart anyway`);
    // adStart must be written (and observed) before placementOpportunityStart: a subscriber is
    // expected to treat this pair as one atomic trigger, acting on whichever record arrives
    // first -- but only adStart carries segmentation_upid_uri (the per-cycle broadcast name to
    // fetch), so if placementOpportunityStart won the race, the subscriber would act with no
    // broadcast name to resolve. Both are frames in the same group (see emit()), so they
    // arrive in this order.
    emit(adStart(breakStartMs, adEventId, adUpidUri(cycle)));
    emit(placementOpportunityStart(breakStartMs, poEventId));

    await sleepUntil(breakEndMs);
    if (!running) break;
    emit(adEnd(breakEndMs, adEventId));
    emit(placementOpportunityEnd(breakEndMs, poEventId));
    stopAd();

    cycle += 1;
}

log("shutting down");
broadcast.close();
conn.close();
