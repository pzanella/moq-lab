// Rewind (stream.sh --dvr): the player's "◀ 10 s" / "Live" controls and the
// "Fetch a past group" readout. Pure, so test/dvr.test.mjs can check it without
// a browser.

// How far one click on "◀ 10 s" goes back.
export const REWIND_STEP_SECONDS = 10;

// The relay keeps `dvr` seconds of groups, but the oldest one can drop out at
// any moment, and a player that asks for it then starts on a hole. Staying one
// margin inside the window keeps the start group cached.
export const REWIND_MARGIN_SECONDS = 5;

// How far back the player may go with this --dvr window, in seconds.
export function maxRewind(dvrSeconds) {
    if (!Number.isFinite(dvrSeconds) || dvrSeconds <= 0) return 0;
    return Math.max(0, Math.floor(dvrSeconds - REWIND_MARGIN_SECONDS));
}

// One step further behind live, but never past what the relay keeps.
export function rewind(behindSeconds, dvrSeconds, step = REWIND_STEP_SECONDS) {
    return Math.min(behindSeconds + step, maxRewind(dvrSeconds));
}

// The <moq-watch> `delay` attribute for a target behind live. null at the live
// edge: the attribute is removed, and the player goes back to its "auto" delay
// (a small jitter buffer). Otherwise it is the whole delay, with its unit:
// @moq/watch 0.6 refuses a bare number (only 0 may have no unit). The player
// also asks the relay for groups up to that old (its subscription's max age),
// so it starts from a past group that the relay still has.
export function delayAttribute(behindSeconds) {
    if (!Number.isFinite(behindSeconds) || behindSeconds <= 0) return null;
    return `${Math.round(behindSeconds * 1000)}ms`;
}

// The relay URL for the player after the n-th rewind or "Live" click. <moq-watch>
// elements share one connection per URL, and a new element on a connection that
// already read the catalog never subscribes to the video. A new query parameter
// (the relay ignores it) gives each new element its own session; the JWT stays.
export function rewindUrl(url, n) {
    if (!n) return url;
    const u = new URL(url);
    u.searchParams.set("rewind", String(n));
    return u.toString();
}

// How far the picture is behind live, in seconds: the newest frame the player
// received (the live edge) minus the frame on screen, both media timestamps in
// ms. null until both are known.
export function behindLive(receivedMs, renderedMs) {
    if (!Number.isFinite(receivedMs) || !Number.isFinite(renderedMs)) return null;
    return Math.max(0, (receivedMs - renderedMs) / 1000);
}

// The group `back` groups before the live one, or null when it would be
// before the first group of the broadcast (groups count from 0).
export function pastGroup(liveGroup, back) {
    if (!Number.isInteger(liveGroup) || !Number.isInteger(back)) return null;
    const group = liveGroup - back;
    return group >= 0 ? group : null;
}

// The dashboard server's path for one group of a track: it forwards it to the
// relay's HTTP /fetch (dashboard/server/server.mjs).
export function fetchPath(track, group) {
    return `/api/fetch/${encodeURIComponent(track)}?group=${encodeURIComponent(group)}`;
}
