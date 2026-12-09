#!/usr/bin/env bash
# Usage: test/stream-sh-smoke.sh CASE
#
# Runs the real ./stream.sh in the background for one CASE, checks the main
# endpoint of that mode, then stops it with SIGINT (what Ctrl+C sends) and
# checks that it exits cleanly and leaves no container behind.
#
# CASE: dashboard, cluster, compare-hls, dvr, live, or sgai.
#
# Needs assets/ci-test.mp4 (and assets/ad.mp4 for sgai). The environment is
# passed on to stream.sh, so MOQ_LAB_IMAGE and MOQ_LAB_NO_BUILD work here too.
# The ports have their own variables, so a run does not clash with a normal
# stream.sh on 4443/8080 (see CONTRIBUTING.md):
#   SMOKE_PORT (14443, the cluster edges use +1 and +2), SMOKE_DASHBOARD_PORT
#   (18090), SMOKE_RTMP_PORT (11935), SMOKE_SRT_PORT (19090).
set -euo pipefail

CASE="${1:?usage: test/stream-sh-smoke.sh dashboard|cluster|compare-hls|dvr|live|sgai}"
cd "$(dirname "$0")/.."

PORT="${SMOKE_PORT:-14443}"
DASH="${SMOKE_DASHBOARD_PORT:-18090}"
RTMP="${SMOKE_RTMP_PORT:-11935}"
SRT="${SMOKE_SRT_PORT:-19090}"
IMAGE="${MOQ_LAB_IMAGE:-moq-lab}"
NAME=ci-test
DASH_ARGS=(--dashboard --dashboard-port "$DASH")

case "$CASE" in
    dashboard) ARGS=("$NAME" "${DASH_ARGS[@]}") ;;
    cluster) ARGS=("$NAME" --cluster "${DASH_ARGS[@]}") ;;
    compare-hls) ARGS=("$NAME" --compare-hls "${DASH_ARGS[@]}") ;;
    dvr) ARGS=("$NAME" --dvr 120) ;;
    live) NAME=live; ARGS=(--live --rtmp-port "$RTMP" --srt-port "$SRT") ;;
    sgai) ARGS=("$NAME" --sgai-mode "${DASH_ARGS[@]}") ;;
    *) echo "unknown case '$CASE'" >&2; exit 2 ;;
esac
BROADCAST="$NAME.hang"
LOG="$(mktemp)"
PUSH_PID=""

# Job control gives the background job its own process group. Without it, bash
# starts background jobs with SIGINT ignored, and stream.sh could not see the
# signal at all. With it, `kill -INT -- -PID` reaches stream.sh and podman
# together, like Ctrl+C reaches every process in the terminal's foreground group.
set -m
./stream.sh "${ARGS[@]}" --port "$PORT" > "$LOG" 2>&1 &
PID=$!
set +m

fail() {
    echo "FAIL ($CASE): $1" >&2
    echo "--- stream.sh output ---" >&2
    cat "$LOG" >&2
    exit 1
}
# On any exit, never leave the stream, the push, or the container running.
on_exit() {
    [ -n "$PUSH_PID" ] && kill "$PUSH_PID" 2>/dev/null || true
    podman rm -f "moq-lab-push-$PID" > /dev/null 2>&1 || true
    if kill -0 "$PID" 2>/dev/null; then kill -INT -- "-$PID" 2>/dev/null || true; sleep 3; fi
    podman rm -f "moq-lab-$PID" > /dev/null 2>&1 || true
    rm -f "$LOG"
    return 0
}
trap on_exit EXIT

# Usage: wait_for SECONDS COMMAND... Runs COMMAND once a second until it succeeds.
wait_for() {
    local tries="$1"; shift
    for _ in $(seq 1 "$tries"); do
        "$@" && return 0
        kill -0 "$PID" 2>/dev/null || fail "stream.sh exited early"
        sleep 1
    done
    return 1
}
# Usage: get URL. The body, or nothing on an error. Kept in a variable and
# grepped with <<<: `curl | grep -q` races with pipefail (grep exits first).
get() { curl -sf -m 5 "$1" 2>/dev/null || true; }
announced() { grep -q "$2" <<< "$(get "http://localhost:$1/announced")"; }
has_video() { grep -q '"video"' <<< "$(get "http://localhost:$1/fetch/$BROADCAST/catalog.json")"; }
# Usage: api PATH NODE_CONDITION. Reads JSON from the dashboard as `r`.
api() {
    curl -sf -m 5 "http://localhost:$DASH$1" 2>/dev/null | node -e "
        const r = JSON.parse(require('fs').readFileSync(0));
        process.exit(($2) ? 0 : 1);
    "
}

# --live: no file, so push a test pattern over RTMP, like OBS would. The host's
# ffmpeg if there is one; else the image's own, with --network host (Linux).
if [ "$CASE" = live ]; then
    PUSH=(-hide_banner -v error -re -f lavfi -i "testsrc=size=320x240:rate=15" -f lavfi -i "sine=frequency=1000"
        -t 60 -c:v libx264 -preset veryfast -tune zerolatency -g 15 -pix_fmt yuv420p -c:a aac
        -f flv "rtmp://127.0.0.1:$RTMP/live/ci")
    wait_for 120 grep -q "RTMP listening" "$LOG" || fail "no RTMP listener"
    if command -v ffmpeg > /dev/null; then
        ffmpeg -nostdin "${PUSH[@]}" &
        PUSH_PID=$!
    else
        podman run -d --name "moq-lab-push-$PID" --network host --entrypoint ffmpeg "$IMAGE" "${PUSH[@]}" > /dev/null
    fi
fi

# 120 s: without MOQ_LAB_NO_BUILD, this includes `podman build`.
wait_for 120 announced "$PORT" "$BROADCAST" || fail "$BROADCAST never announced on port $PORT"
wait_for 20 has_video "$PORT" || fail "no video in the catalog"
echo "ok   $BROADCAST announced, catalog has video"

case "$CASE" in
    dashboard)
        api /api/config "r.broadcast === '$BROADCAST' && r.relayPort === $PORT && r.mode === 'base'" ||
            fail "unexpected /api/config"
        # curl -m exits 28 on its timeout, which is how an endless SSE stream ends here.
        events="$(curl -sN -m 5 "http://localhost:$DASH/api/events" || true)"
        grep -q '^event: log' <<< "$events" || fail "no log events on /api/events"
        echo "ok   dashboard /api/config and /api/events"
        ;;
    cluster)
        for edge in "$((PORT + 1))" "$((PORT + 2))"; do
            wait_for 30 announced "$edge" "$BROADCAST" || fail "$BROADCAST not announced on edge $edge"
            wait_for 20 has_video "$edge" || fail "no catalog through edge $edge"
        done
        wait_for 30 api /api/relay "r.nodes?.length === 3 && r.nodes.every((n) => n.up)" ||
            fail "/api/relay never listed 3 nodes up"
        echo "ok   both edges serve the broadcast, /api/relay lists 3 nodes up"
        ;;
    compare-hls)
        base="http://localhost:$DASH/hls/$BROADCAST"
        media_has_segment() {
            local video
            video="$(grep -m1 '^video/' <<< "$(get "$base/master.m3u8")" || true)"
            [ -n "$video" ] && grep -q '^seg/' <<< "$(get "$base/$video")"
        }
        wait_for 30 media_has_segment || fail "the HLS playlist never listed a segment"
        echo "ok   /hls playlist lists segments"
        ;;
    dvr)
        # The test clip has one keyframe per 6 s loop, so one group per 6 s.
        # Wait for group 3, then fetch group 0: about 18 s old, still kept with --dvr 120.
        status() {
            curl -s -m 1 -o /dev/null -w "%{http_code}" \
                "http://localhost:$PORT/fetch/$BROADCAST/0.m4s?group=$1" || true
        }
        group3() { [ "$(status 3)" = 200 ]; }
        wait_for 60 group3 || fail "the live group never reached 3"
        got="$(status 0)"
        [ "$got" = 200 ] || fail "old group 0: HTTP $got, expected 200"
        echo "ok   old group 0 still served (HTTP 200)"
        ;;
    live)
        echo "ok   live push over RTMP published"
        ;;
    sgai)
        # The ad broadcast is only published during an ad break, so only the
        # events broadcast (always on) is checked here.
        wait_for 30 announced "$PORT" "$NAME-events" || fail "the events broadcast was never announced"
        api /api/config "r.mode === 'sgai' && r.eventsBroadcast === '$NAME-events'" || fail "unexpected /api/config"
        echo "ok   events broadcast announced, dashboard in sgai mode"
        ;;
esac

# Ctrl+C: SIGINT to the whole process group, then a clean exit within 30 s.
# 130 is what a shell reports for a program stopped by SIGINT.
kill -INT -- "-$PID"
for _ in $(seq 1 30); do
    kill -0 "$PID" 2>/dev/null || break
    sleep 1
done
kill -0 "$PID" 2>/dev/null && fail "stream.sh still running 30 s after SIGINT"
code=0
wait "$PID" || code=$?
[ "$code" = 0 ] || [ "$code" = 130 ] || fail "stream.sh exited with $code after SIGINT"
podman container exists "moq-lab-$PID" && fail "container moq-lab-$PID still there after exit"
echo "ok   SIGINT: stream.sh exited with $code, container removed"
