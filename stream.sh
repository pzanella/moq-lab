#!/usr/bin/env bash
# Usage: stream.sh [name] [--source URL] [--abr-ladder] [--port N] [--ssai-mode] [--ad-break-every N]
#                   [--csai-mode] [--ad-break-length N]
#                   [--sgai-mode] [--auth] [--auth-key FILE]
#                   [--dashboard] [--dashboard-port N] [--compare-hls] [--netem PROFILE]
#                   [--cluster] [--live] [--rtmp-port N] [--srt-port N]
#                   [--format cmaf|legacy|loc] [--dvr [SECONDS]]
#
# --source URL         Stream from an http(s) URL -- an MP4 file, an HLS playlist
#                      (.m3u8), or a DASH manifest (.mpd), on demand or live --
#                      instead of assets/<name>.mp4. <name> then only names the
#                      broadcast (default: live). Not available with --ssai-mode.
#                      See docs/stream-from-url.md.
# --ad-break-every N   Seconds of content between ad breaks (default: 30). Shared by
#                      --ssai-mode, --csai-mode, and --sgai-mode.
# --ad-break-length N  CSAI only: seconds between the Break Start and Break End SCTE-35
#                      cues (default: 6). No ad video is interleaved -- the client
#                      decides what to do with the cues.
# --sgai-mode          Server-Guided Ad Insertion: content and ad are published as
#                      independent MoQ broadcasts, and a Node process in the
#                      container publishes SCTE-35-shaped Event Timeline signaling
#                      on a third broadcast. See docs/modes/sgai.md. The ad break's own length is
#                      always assets/ad.mp4's real duration (auto-detected via ffprobe,
#                      minus a small pipeline-latency margin) -- to test a different ad
#                      break length, use a different ad.mp4.
# --blackout-at N      CSAI or SGAI: fire a one-shot regional-blackout demo (Program
#                      Blackout Override) N seconds into the run -- in-band as a binary
#                      SCTE-35 cue for CSAI, as an Event Timeline JSON record for SGAI.
# --blackout-length N  CSAI or SGAI: seconds until the blackout restores (default: 10).
# --personalized-ads   SGAI only: template ad upids with a %token% placeholder --
#                      see the --token flag on sgai/debug-subscriber.mjs.
# --auth               Only accept connections with a JWT. A new signing key is made for
#                      this run; a viewer token is printed at startup. Without --auth or
#                      --auth-key, the stream is public.
# --auth-key FILE      Like --auth, but sign with this key (a JWK file, e.g. from
#                      `moq auth generate`), so tokens stay valid across runs.
# --dashboard          Also serve the real-time monitoring web UI (dashboard/) from the
#                      container, on http://localhost:8080. See docs/dashboard.md.
# --dashboard-port N   Like --dashboard, on port N instead of 8080.
# --compare-hls        With --dashboard: also serve the same stream as HLS (with
#                      `moq export hls`) and play MoQ and HLS side by side in the
#                      dashboard, each with its latency. Not with the ad modes.
#                      See docs/compare-hls.md.
# --netem PROFILE      Shape the network between the relay and its viewers: mobile,
#                      lossy, congested, satellite, udp-blocked, or off (see lib/netem.mjs). With
#                      --dashboard, you can switch profiles there while the stream runs.
#                      See docs/network-lab.md.
# --cluster          Run the relay as a small CDN: an origin relay (the publisher
#                      connects to it) and two edge relays on --port+1 and --port+2,
#                      linked with moq-relay's [cluster] config. Viewers connect to
#                      an edge. With --dashboard, you can stop and start an edge to
#                      see failover. Not with --netem. See docs/cluster.md.
# --live               No file: the container waits for a live push from OBS or
#                      ffmpeg, over RTMP (rtmp://localhost:1935/live, any stream
#                      key) or SRT (srt://localhost:9000?streamid=live), and publishes it to the
#                      relay. <name> names the broadcast (default: live). Not with
#                      --source, --abr-ladder, or the ad modes. See docs/live-ingest.md.
# --rtmp-port N        With --live: the host port for RTMP (default: 1935).
# --srt-port N         With --live: the host port for SRT (default: 9000).
# --format F         The container of the media tracks: cmaf (default, fMP4 into
#                      `moq import fmp4`) or legacy (MPEG-TS into `moq import ts`).
#                      loc is refused: moq-cli 0.14.20 can't publish it. Base
#                      pipeline only (no ad mode, not with --live). See
#                      docs/media-formats.md.
# --dvr [SECONDS]      Keep SECONDS (default: 60) of past groups in the relay, so a
#                      player can watch behind live and a FETCH can still get an
#                      old group. With --dashboard, the player gets "◀ 10 s" and
#                      "Live" buttons. Base pipeline only (no ad mode). See
#                      docs/dvr.md.
set -euo pipefail

# Two environment variables, mainly for CI and for testing a change next to a
# normal run (see CONTRIBUTING.md):
#   MOQ_LAB_IMAGE=TAG    the image tag to build and run (default: moq-lab).
#   MOQ_LAB_NO_BUILD=1   skip `podman build` and run the TAG image that is already
#                        there (for example one loaded with `podman load`).
IMAGE="${MOQ_LAB_IMAGE:-moq-lab}"
NO_BUILD="${MOQ_LAB_NO_BUILD:-}"

# Yellow only when stderr is an actual terminal -- keeps piped/redirected output
# (logs, CI) free of escape codes.
warn() {
    if [ -t 2 ]; then
        printf '\033[33mWarning: %s\033[0m\n' "$1" >&2
    else
        printf 'Warning: %s\n' "$1" >&2
    fi
}

NAME="bbb"
NAME_SET=false
SOURCE=""
ABR_LADDER=false
PORT=4443
SSAI=false
AD_BREAK_EVERY=30
CSAI=false
AD_BREAK_LENGTH=6
AD_BREAK_LENGTH_SET=false
SGAI=false
BLACKOUT_AT=""
BLACKOUT_LENGTH=10
PERSONALIZED_ADS=false
AUTH=false
AUTH_KEY_FILE=""
DASHBOARD=false
DASHBOARD_PORT=8080
COMPARE_HLS=false
NETEM=""
CLUSTER=false
LIVE=false
RTMP_PORT=1935
SRT_PORT=9000
FORMAT=cmaf
FORMAT_SET=false
DVR=""

while [ $# -gt 0 ]; do
    case "$1" in
        --abr-ladder) ABR_LADDER=true; shift ;;
        --port) PORT="$2"; shift 2 ;;
        --ssai-mode) SSAI=true; shift ;;
        --ad-break-every) AD_BREAK_EVERY="$2"; shift 2 ;;
        --csai-mode) CSAI=true; shift ;;
        --ad-break-length) AD_BREAK_LENGTH="$2"; AD_BREAK_LENGTH_SET=true; shift 2 ;;
        --sgai-mode) SGAI=true; shift ;;
        --blackout-at) BLACKOUT_AT="$2"; shift 2 ;;
        --blackout-length) BLACKOUT_LENGTH="$2"; shift 2 ;;
        --personalized-ads) PERSONALIZED_ADS=true; shift ;;
        --auth) AUTH=true; shift ;;
        --auth-key) AUTH=true; AUTH_KEY_FILE="$2"; shift 2 ;;
        --dashboard) DASHBOARD=true; shift ;;
        --dashboard-port) DASHBOARD=true; DASHBOARD_PORT="$2"; shift 2 ;;
        --compare-hls) COMPARE_HLS=true; shift ;;
        --source) SOURCE="$2"; shift 2 ;;
        --netem) NETEM="$2"; shift 2 ;;
        --cluster) CLUSTER=true; shift ;;
        --live) LIVE=true; shift ;;
        --rtmp-port) RTMP_PORT="$2"; shift 2 ;;
        --srt-port) SRT_PORT="$2"; shift 2 ;;
        --format) FORMAT="$2"; FORMAT_SET=true; shift 2 ;;
        # SECONDS is optional: only a plain number after --dvr is taken as it, so
        # `--dvr bbb` still reads bbb as the name.
        --dvr)
            if [[ "${2:-}" =~ ^[0-9]+$ ]]; then DVR="$2"; shift 2; else DVR=60; shift; fi
            ;;
        *) NAME="$1"; NAME_SET=true; shift ;;
    esac
done

MODES_ON=0
[ "$SSAI" = true ] && MODES_ON=$((MODES_ON + 1))
[ "$CSAI" = true ] && MODES_ON=$((MODES_ON + 1))
[ "$SGAI" = true ] && MODES_ON=$((MODES_ON + 1))
if [ "$MODES_ON" -gt 1 ]; then
    echo "--ssai-mode, --csai-mode, and --sgai-mode are mutually exclusive (different pipelines)." >&2
    exit 1
fi

# Each format maps to one `moq import` input in run-stream.sh. LOC is a real
# hang container (and @moq/watch plays it), but moq-cli 0.14.20 has no input that
# produces it, so say that instead of quietly streaming something else.
case "$FORMAT" in
    cmaf|legacy) ;;
    loc)
        echo "--format loc: moq-cli 0.14.20 can't publish LOC. \`moq import\` picks the container from its input (fmp4 gives cmaf, ts gives legacy) and has no option for LOC; only moq-dev's GStreamer plugin writes it. @moq/watch 0.6 could play it. See docs/media-formats.md." >&2
        exit 1
        ;;
    *)
        echo "--format: expected cmaf, legacy, or loc, got '$FORMAT'." >&2
        exit 1
        ;;
esac
# The ad pipelines each need one input: SSAI and SGAI use fMP4 (cmaf), CSAI
# uses MPEG-TS (legacy) for its SCTE-35 track.
if [ "$FORMAT_SET" = true ] && [ "$MODES_ON" -gt 0 ]; then
    echo "--format only works with the base pipeline (no --ssai-mode, --csai-mode, or --sgai-mode)." >&2
    exit 1
fi

# --dvr changes how long the base pipeline's `moq import` keeps its groups; the
# ad pipelines publish and splice their own way, so they are left out.
if [ -n "$DVR" ]; then
    if [ "$DVR" -lt 1 ]; then
        echo "--dvr: expected a number of seconds above 0, got '$DVR'." >&2
        exit 1
    fi
    if [ "$MODES_ON" -gt 0 ]; then
        echo "--dvr only works with the base pipeline (no --ssai-mode, --csai-mode, or --sgai-mode)." >&2
        exit 1
    fi
fi

# Only http(s): ffmpeg would otherwise also accept file://, pipes, and other
# protocols here. run-stream.sh checks the URL is readable before streaming.
if [ -n "$SOURCE" ]; then
    if ! [[ "$SOURCE" =~ ^https?://[^[:space:]]+$ ]]; then
        echo "--source: expected an http:// or https:// URL, got '$SOURCE'." >&2
        exit 1
    fi
    # Never valid in a URL, but zsh's paste handling adds them before ? = & ~ *
    # (and they survive inside quotes). Sent as-is, they break signed URLs
    # (a 403 from the CDN), so name the real problem instead.
    if [[ "$SOURCE" == *\\* ]]; then
        echo "--source: the URL contains backslashes (\\), which your shell probably added when pasting it. Remove them, and wrap the URL in single quotes: --source 'https://...'" >&2
        exit 1
    fi
    if [ "$SSAI" = true ]; then
        echo "--source can't be combined with --ssai-mode: SSAI cuts the content at fixed offsets, which needs a local file (assets/<name>.mp4)." >&2
        exit 1
    fi
    [ "$NAME_SET" = true ] || NAME="live"
fi

# --ad-break-length only drives CSAI's Break Start/End cue spacing. SSAI and SGAI always
# use assets/ad.mp4's own real duration (see docs/modes/sgai.md), so a value passed here
# would be silently discarded further down -- warn instead of doing that quietly.
if [ "$AD_BREAK_LENGTH_SET" = true ] && [ "$CSAI" != true ]; then
    warn "--ad-break-length only applies to --csai-mode; ignored here (SSAI/SGAI always use assets/ad.mp4's real duration)."
fi

if [ -n "$BLACKOUT_AT" ] && [ "$CSAI" != true ] && [ "$SGAI" != true ]; then
    warn "--blackout-at/--blackout-length only apply to --csai-mode/--sgai-mode; ignored here."
fi

if [ "$PERSONALIZED_ADS" = true ] && [ "$SGAI" != true ]; then
    warn "--personalized-ads only applies to --sgai-mode; ignored here."
fi

if [ -n "$AUTH_KEY_FILE" ] && [ ! -f "$AUTH_KEY_FILE" ]; then
    echo "--auth-key: $AUTH_KEY_FILE not found. Create one with: podman run --rm --entrypoint moq $IMAGE auth generate --out - > $AUTH_KEY_FILE" >&2
    exit 1
fi

# The container checks the name against lib/netem.mjs's profiles; this only keeps
# anything that isn't a plain name out of the podman command line.
if [ -n "$NETEM" ] && ! [[ "$NETEM" =~ ^[a-z-]+$ ]]; then
    echo "--netem: expected a profile name (mobile, lossy, congested, satellite, udp-blocked, off), got '$NETEM'." >&2
    exit 1
fi

# The HLS view lives in the dashboard. The ad modes are left out: SSAI restarts
# its pipeline, CSAI publishes a separate SCTE-35 track, and SGAI switches between
# broadcasts, so an HLS copy of one broadcast would not compare like for like.
if [ "$COMPARE_HLS" = true ]; then
    if [ "$DASHBOARD" != true ]; then
        echo "--compare-hls needs --dashboard: the side-by-side view is in the dashboard." >&2
        exit 1
    fi
    if [ "$MODES_ON" -gt 0 ]; then
        echo "--compare-hls only works with the base stream (no --ssai-mode, --csai-mode, or --sgai-mode)." >&2
        exit 1
    fi
fi

if [ "$DASHBOARD" = true ] && [ "$DASHBOARD_PORT" = "$PORT" ]; then
    echo "--dashboard-port must differ from --port ($PORT): the relay already serves its HTTP API there." >&2
    exit 1
fi

# The edges listen on PORT+1 and PORT+2 (run-stream.sh does the same sum).
# --netem is refused: it shapes the traffic of one relay port, and with
# --cluster the viewers are on the edges.
if [ "$CLUSTER" = true ]; then
    if [ -n "$NETEM" ]; then
        echo "--cluster can't be combined with --netem: the network lab shapes one relay port, and with --cluster the viewers are on the edge ports." >&2
        exit 1
    fi
    if [ "$DASHBOARD" = true ] && { [ "$DASHBOARD_PORT" = "$((PORT + 1))" ] || [ "$DASHBOARD_PORT" = "$((PORT + 2))" ]; }; then
        echo "--dashboard-port must differ from --port+1 and --port+2 ($((PORT + 1)), $((PORT + 2))): the edge relays listen there with --cluster." >&2
        exit 1
    fi
fi

# --live has no file to read: the media comes from OBS or ffmpeg while the
# container runs. The ad modes and the ABR ladder cut or re-encode a known
# source, but moq-cli's RTMP/SRT listeners publish the push as it arrives, so
# they are refused here instead of failing later.
if [ "$LIVE" = true ]; then
    if [ -n "$SOURCE" ]; then
        echo "--live can't be combined with --source: the media comes from your encoder (OBS, ffmpeg), not from a URL." >&2
        exit 1
    fi
    if [ "$MODES_ON" -gt 0 ] || [ "$ABR_LADDER" = true ]; then
        echo "--live only works with the base stream (no --ssai-mode, --csai-mode, --sgai-mode, or --abr-ladder)." >&2
        exit 1
    fi
    # moq-cli's RTMP (FLV) and SRT (MPEG-TS) listeners pick the container
    # themselves, and both write legacy; no ffmpeg in the container could change it.
    if [ "$FORMAT_SET" = true ]; then
        echo "--live can't be combined with --format: moq-cli's RTMP and SRT listeners always publish the legacy container." >&2
        exit 1
    fi
    for INGEST_PORT in "$RTMP_PORT" "$SRT_PORT"; do
        if ! [[ "$INGEST_PORT" =~ ^[0-9]+$ ]]; then
            echo "--rtmp-port/--srt-port: expected a port number, got '$INGEST_PORT'." >&2
            exit 1
        fi
    done
    [ "$NAME_SET" = true ] || NAME="live"
elif [ "$RTMP_PORT" != 1935 ] || [ "$SRT_PORT" != 9000 ]; then
    warn "--rtmp-port/--srt-port only apply to --live; ignored here."
fi

# This whole project is self-contained -- MOQ_DIR is the only path this
# script needs to find everything else (assets, Containerfile).
MOQ_DIR="$(cd "$(dirname "$0")" && pwd)"
INPUT="$MOQ_DIR/assets/$NAME.mp4"
AD_INPUT="$MOQ_DIR/assets/ad.mp4"

if [ -z "$SOURCE" ] && [ "$LIVE" != true ] && [ ! -f "$INPUT" ]; then
    echo "Missing $INPUT. Put a test clip at assets/$NAME.mp4 (or pass --source URL) and try again." >&2
    exit 1
fi

if [ "$SSAI" = true ] && [ ! -f "$AD_INPUT" ]; then
    warn "$AD_INPUT not found. SSAI disabled; streaming content only."
    SSAI=false
fi

if [ "$SGAI" = true ] && [ ! -f "$AD_INPUT" ]; then
    warn "$AD_INPUT not found. SGAI disabled; streaming content only."
    SGAI=false
fi

if ! command -v podman >/dev/null 2>&1; then
    echo "Podman is required to run the MoQ streaming sandbox. Install it from https://podman.io/docs/installation (the native installer, not Homebrew -- see the README) and try again." >&2
    exit 1
fi

# On macOS, Podman needs a running Linux VM ("machine") before `podman info`/`build`/`run`
# work at all. Bootstrap it here on first use rather than making that a separate manual step
# -- `podman machine init` only creates the VM (a local, disposable resource: `podman machine
# rm` undoes it), it doesn't install Podman itself, so this is safe to automate. Linux podman
# is rootless-native and has no machine concept, so this only runs on Darwin; if `podman info`
# is failing there for some other reason, the final check below still catches it.
if ! podman info >/dev/null 2>&1 && [ "$(uname -s)" = "Darwin" ]; then
    echo "Podman machine not ready -- setting it up (first run only, may take a minute)..." >&2
    # No `| grep -q`: with pipefail, grep can exit before podman and fail the pipe.
    if [ -z "$(podman machine list --format '{{.Name}}' 2>/dev/null)" ]; then
        podman machine init
    fi
    podman machine start 2>/dev/null || true
fi

if ! podman info >/dev/null 2>&1; then
    echo "Podman is not ready. On macOS, try 'podman machine init && podman machine start' manually; on Linux, check your Podman install." >&2
    exit 1
fi

CONTAINER_NAME="moq-lab-$$"

cleanup() { podman rm -f "$CONTAINER_NAME" 2>/dev/null || true; }
trap cleanup EXIT

if [ "$NO_BUILD" = 1 ]; then
    if ! podman image exists "$IMAGE"; then
        echo "MOQ_LAB_NO_BUILD=1, but there is no image '$IMAGE'. Build, pull, or load it first, or unset MOQ_LAB_NO_BUILD." >&2
        exit 1
    fi
    echo "MOQ_LAB_NO_BUILD=1: using the image '$IMAGE' as it is." >&2
else
    echo "Building sandbox image (ffmpeg + moq)... moq/moq-relay are downloaded as prebuilt binaries, first build should only take a few seconds beyond the base image pull"
    podman build -t "$IMAGE" "$MOQ_DIR"
fi

if [ "$ABR_LADDER" = true ]; then
    BROADCAST="$NAME.multi.hang"
else
    BROADCAST="$NAME.hang"
fi
AD_BROADCAST="$NAME-ad.hang"
EVENTS_BROADCAST="$NAME-events"

# Made with the image's own `moq auth`, so the host needs no extra tools. run-stream.sh
# gets the key and a publish token through the environment. `**` grants every path.
AUTH_ARGS=()
if [ "$AUTH" = true ]; then
    moq_cli() { podman run --rm -i --entrypoint moq "$IMAGE" "$@"; }
    if [ -n "$AUTH_KEY_FILE" ]; then
        AUTH_KEY=$(cat "$AUTH_KEY_FILE")
    else
        AUTH_KEY=$(moq_cli auth generate --out -)
    fi
    PUBLISH_JWT=$(printf '%s' "$AUTH_KEY" | moq_cli auth sign --key - --publish '**' --subscribe '**')
    VIEWER_JWT=$(printf '%s' "$AUTH_KEY" | moq_cli auth sign --key - --subscribe '**' \
        --expires "$(( $(date +%s) + 86400 ))")
    AUTH_ARGS=(-e "MOQ_LAB_AUTH_KEY=$AUTH_KEY" -e "MOQ_LAB_JWT=$PUBLISH_JWT")

    echo "Auth enabled: the relay only accepts connections with a valid JWT." >&2
    echo "Viewer token (subscribe only, valid for 24 hours):" >&2
    echo "  $VIEWER_JWT" >&2
    echo "Relay URL for the player: https://localhost:${PORT}/?jwt=$VIEWER_JWT" >&2
fi

# run-stream.sh starts the dashboard server only when it sees MOQ_LAB_DASHBOARD_PORT.
DASHBOARD_ARGS=()
if [ "$DASHBOARD" = true ]; then
    DASHBOARD_ARGS=(-e "MOQ_LAB_DASHBOARD_PORT=$DASHBOARD_PORT" -p "$DASHBOARD_PORT:$DASHBOARD_PORT/tcp")
    [ "$AUTH" = true ] && DASHBOARD_ARGS+=(-e "MOQ_LAB_VIEWER_JWT=$VIEWER_JWT")
    [ "$COMPARE_HLS" = true ] && DASHBOARD_ARGS+=(-e "MOQ_LAB_COMPARE_HLS=true")
    echo "Dashboard: http://localhost:${DASHBOARD_PORT} (live once the container is up)" >&2
fi

# run-stream.sh starts the two edge relays only when it sees MOQ_LAB_CLUSTER. Each
# edge needs its port published like the origin's: UDP for QUIC, TCP for HTTP.
CLUSTER_ARGS=()
if [ "$CLUSTER" = true ]; then
    CLUSTER_ARGS=(-e MOQ_LAB_CLUSTER=true)
    for EDGE_PORT in "$((PORT + 1))" "$((PORT + 2))"; do
        CLUSTER_ARGS+=(-p "$EDGE_PORT:$EDGE_PORT/udp" -p "$EDGE_PORT:$EDGE_PORT/tcp")
    done
    echo "Cluster: origin relay on port ${PORT} (the publisher connects here), edge relays for viewers:" >&2
    echo "  https://localhost:$((PORT + 1))/  https://localhost:$((PORT + 2))/" >&2
fi

# run-stream.sh reads the format from MOQ_LAB_FORMAT (default cmaf).
FORMAT_ARGS=(-e "MOQ_LAB_FORMAT=$FORMAT")
# run-stream.sh reads the DVR window from MOQ_LAB_DVR (empty: off).
if [ -n "$DVR" ]; then
    FORMAT_ARGS+=(-e "MOQ_LAB_DVR=$DVR")
    echo "DVR: the relay keeps ${DVR}s of past groups (see docs/dvr.md)." >&2
fi
[ "$FORMAT" != cmaf ] && echo "Media format: $FORMAT (see docs/media-formats.md)." >&2

# tc needs NET_ADMIN, inside the container's own network namespace only. Without
# --netem the container doesn't get it.
NETEM_ARGS=()
if [ -n "$NETEM" ]; then
    NETEM_ARGS=(--cap-add NET_ADMIN -e "MOQ_LAB_NETEM=$NETEM")
fi

# run-stream.sh starts the RTMP and SRT listeners only when it sees MOQ_LAB_LIVE.
# Inside the container they always use 1935 (TCP) and 9000 (UDP); only the host
# side of the port mapping changes with --rtmp-port/--srt-port.
LIVE_ARGS=()
if [ "$LIVE" = true ]; then
    LIVE_ARGS=(-e MOQ_LAB_LIVE=true -e "MOQ_LAB_RTMP_PORT=$RTMP_PORT" -e "MOQ_LAB_SRT_PORT=$SRT_PORT"
        -p "$RTMP_PORT:1935/tcp" -p "$SRT_PORT:9000/udp")
    echo "Live ingest: push H.264/AAC from OBS or ffmpeg to one of:" >&2
    echo "  rtmp://localhost:${RTMP_PORT}/live   (OBS: Service Custom, any stream key)" >&2
    echo "  srt://localhost:${SRT_PORT}?streamid=live   (any stream id, but one is needed)" >&2
fi

# run-stream.sh's first argument: the mounted local file, the --source URL as-is,
# or nothing with --live.
CONTAINER_VOLUMES=()
if [ "$LIVE" = true ]; then
    CONTAINER_INPUT=""
elif [ -n "$SOURCE" ]; then
    CONTAINER_INPUT="$SOURCE"
else
    CONTAINER_INPUT=/media/input.mp4
    CONTAINER_VOLUMES+=(-v "$INPUT:/media/input.mp4:ro")
fi
if [ "$SSAI" = true ] || [ "$SGAI" = true ]; then
    CONTAINER_VOLUMES+=(-v "$AD_INPUT:/media/ad.mp4:ro")
fi

# -it only from a terminal: there Ctrl+C reaches the container through the TTY.
# Without one (CI, a background job, a pipe), a TTY means nothing and podman
# warns "The input device is not a TTY", so no -i/-t is passed; podman then
# forwards SIGINT/SIGTERM to the container itself (--sig-proxy, on by default).
TTY_ARGS=()
[ -t 0 ] && TTY_ARGS=(-it)

# Positions 9-15 of run-stream.sh are only read by the ad mode they belong to.
podman run --name "$CONTAINER_NAME" --rm ${TTY_ARGS[@]+"${TTY_ARGS[@]}"} --init \
    ${CONTAINER_VOLUMES[@]+"${CONTAINER_VOLUMES[@]}"} ${AUTH_ARGS[@]+"${AUTH_ARGS[@]}"} ${DASHBOARD_ARGS[@]+"${DASHBOARD_ARGS[@]}"} ${NETEM_ARGS[@]+"${NETEM_ARGS[@]}"} "${FORMAT_ARGS[@]}" \
    ${LIVE_ARGS[@]+"${LIVE_ARGS[@]}"} -p "$PORT:$PORT/udp" -p "$PORT:$PORT/tcp" ${CLUSTER_ARGS[@]+"${CLUSTER_ARGS[@]}"} \
    "$IMAGE" "$CONTAINER_INPUT" "$BROADCAST" "$ABR_LADDER" "$PORT" "$SSAI" "$AD_BREAK_EVERY" "$CSAI" "$AD_BREAK_LENGTH" \
    "$SGAI" "$AD_BROADCAST" "$BLACKOUT_AT" "$BLACKOUT_LENGTH" "" "$PERSONALIZED_ADS" "$EVENTS_BROADCAST"
