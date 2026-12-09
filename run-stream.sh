#!/usr/bin/env bash
set -euo pipefail

# Yellow only when stderr is an actual terminal -- keeps piped/redirected output
# (podman logs, CI) free of escape codes.
warn() {
    if [ -t 2 ]; then
        printf '\033[33mWarning: %s\033[0m\n' "$1" >&2
    else
        printf 'Warning: %s\n' "$1" >&2
    fi
}

INPUT="$1"
BROADCAST="$2"
ABR_LADDER="$3"
PORT="$4"
SSAI="${5:-false}"
AD_BREAK_EVERY="${6:-30}"
CSAI="${7:-false}"
AD_BREAK_LENGTH="${8:-6}"
SGAI="${9:-false}"
AD_BROADCAST="${10:-}"
# The blackout demo is shared by CSAI and SGAI.
BLACKOUT_AT="${11:-}"
BLACKOUT_LENGTH="${12:-10}"
BLACKOUT_ALT_UPID="${13:-}"
PERSONALIZED_ADS="${14:-false}"
EVENTS_BROADCAST="${15:-}"
AD="/media/ad.mp4"

# Set by stream.sh --auth/--auth-key. With a key, the relay (HTTP API included) only
# accepts JWTs signed with it; without one, it is public.
JWT_QUERY=""
if [ -n "${MOQ_LAB_AUTH_KEY:-}" ]; then
    JWT_QUERY="?jwt=${MOQ_LAB_JWT:?MOQ_LAB_JWT is required with MOQ_LAB_AUTH_KEY}"
fi
# Publishers inside the container use 127.0.0.1, not "localhost", so the ingest
# always takes a loopback address that lib/netem.mjs never shapes (viewer traffic
# arrives on an address of eth0, also over IPv6).
RELAY_URL="http://127.0.0.1:${PORT}/${JWT_QUERY}"
# The relay's internal listener: Prometheus /metrics and /sessions, with no auth.
# It is bound to loopback, so only processes inside the container (the dashboard
# server) can reach it; stream.sh never publishes this port.
RELAY_INTERNAL="127.0.0.1:9101"

# Set by stream.sh --cluster: the relay above becomes the origin (the publishers
# connect to it), and two edge relays join it with moq-relay's [cluster] config,
# like the edge servers of a CDN. Viewers connect to an edge; an edge pulls each
# track from the origin once, however many viewers it has. All three run in this
# container: edge N listens on PORT+N, with its own internal listener on 9101+N.
CLUSTER="${MOQ_LAB_CLUSTER:-false}"
EDGE_PORTS=()
CLUSTER_ARGS=()
if [ "$CLUSTER" = true ]; then
    EDGE_PORTS=("$((PORT + 1))" "$((PORT + 2))")
    CLUSTER_ARGS=(--cluster-edges "${EDGE_PORTS[0]}=127.0.0.1:9102,${EDGE_PORTS[1]}=127.0.0.1:9103")
fi

# Set by stream.sh --format: the hang container of the media tracks. moq-cli has
# no flag for it: `moq import` picks the container from what it reads. fMP4 on
# stdin gives "cmaf" (the default, and what this sandbox always published), and
# MPEG-TS gives "legacy". It has no way to publish "loc" (only moq-dev's
# GStreamer plugin can), so stream.sh refuses that one before we get here.
FORMAT="${MOQ_LAB_FORMAT:-cmaf}"
case "$FORMAT" in
    cmaf|legacy) ;;
    *) echo "Unknown media format '$FORMAT' (expected cmaf or legacy)." >&2; exit 1 ;;
esac
if [ "$FORMAT" != cmaf ] && { [ "$SSAI" = true ] || [ "$CSAI" = true ] || [ "$SGAI" = true ]; }; then
    echo "--format $FORMAT only works with the base pipeline (no ad mode)." >&2
    exit 1
fi

# Set by stream.sh --dvr: how many seconds of past groups the relay keeps, so a
# player can watch behind live and a FETCH can still get an old group. Two
# settings must agree, and each one alone is not enough:
# - `moq import --max-age` is the retention the publisher declares on its media
#   tracks (hang's default is 30s). Relays keep a non-latest group fetchable for
#   that long, in media time.
# - the relay's [cache] duration is a wall-clock limit (also 30s by default): a
#   group nobody read or wrote for that long is dropped, whatever the track asks.
# Empty means off: both stay at their 30s defaults.
DVR="${MOQ_LAB_DVR:-}"
IMPORT_ARGS=()
if [ -n "$DVR" ]; then
    if ! [[ "$DVR" =~ ^[0-9]+$ ]] || [ "$DVR" -lt 1 ]; then
        echo "Unknown DVR window '$DVR' (expected a number of seconds)." >&2
        exit 1
    fi
    if [ "$SSAI" = true ] || [ "$CSAI" = true ] || [ "$SGAI" = true ]; then
        echo "--dvr only works with the base pipeline (no ad mode)." >&2
        exit 1
    fi
    IMPORT_ARGS=(--max-age "${DVR}s")
fi

# Set by stream.sh --netem: shapes what the relay sends to its viewers with one of
# lib/netem.mjs's profiles. Applied before the relay starts, so no viewer ever sees
# the unshaped network, and before the dashboard server starts, which inherits
# MOQ_LAB_NETEM_PORT to switch profiles later. stream.sh adds the NET_ADMIN
# capability tc needs.
if [ -n "${MOQ_LAB_NETEM:-}" ]; then
    export MOQ_LAB_NETEM_PORT="$PORT"
    NETEM_SHAPING=$(node /usr/local/bin/lib/netem.mjs "$MOQ_LAB_NETEM") || exit 1
    echo "Network profile '$MOQ_LAB_NETEM': ${NETEM_SHAPING:-no shaping}" >&2
fi

# Set by stream.sh --dashboard/--dashboard-port. Everything this script and its
# children print is tee'd to a file the dashboard server tails for its log view,
# and the pass-through proxies before `moq import` record an ingest clock for
# its end-to-end latency readout (lib/ingest-clock.mjs).
DASHBOARD_PORT="${MOQ_LAB_DASHBOARD_PORT:-}"
if [ -n "$DASHBOARD_PORT" ]; then
    DASHBOARD_LOG=/tmp/moq-lab.log
    export MOQ_LAB_INGEST_CLOCK=/tmp/moq-lab-ingest.json
    exec > >(tee -a "$DASHBOARD_LOG") 2> >(tee -a "$DASHBOARD_LOG" >&2)

    if [ "$SSAI" = true ]; then DASHBOARD_MODE=ssai
    elif [ "$CSAI" = true ]; then DASHBOARD_MODE=csai
    elif [ "$SGAI" = true ]; then DASHBOARD_MODE=sgai
    elif [ "${MOQ_LAB_LIVE:-}" = true ]; then DASHBOARD_MODE=live
    else DASHBOARD_MODE=base
    fi
    # Set by stream.sh --compare-hls: `moq export hls` (started below, once the
    # relay is up) serves the broadcast as HLS on this loopback port, and the
    # dashboard server forwards /hls/ to it, so the browser gets it from the
    # same origin as the page.
    HLS_ARGS=()
    if [ "${MOQ_LAB_COMPARE_HLS:-}" = true ]; then
        HLS_PORT=4441
        HLS_ARGS=(--hls-port "$HLS_PORT")
    fi
    # Not in the cleanup traps below: it lives as long as the container, and the
    # container's --init reaps it when this script exits.
    node /usr/local/bin/dashboard/server/server.mjs \
        --port "$DASHBOARD_PORT" --relay-port "$PORT" --broadcast "$BROADCAST" \
        --mode "$DASHBOARD_MODE" --abr-ladder "$ABR_LADDER" \
        --relay-internal "$RELAY_INTERNAL" ${CLUSTER_ARGS[@]+"${CLUSTER_ARGS[@]}"} \
        --log-file "$DASHBOARD_LOG" --ingest-file "$MOQ_LAB_INGEST_CLOCK" \
        --dvr "${DVR:-0}" ${HLS_ARGS[@]+"${HLS_ARGS[@]}"} &
fi

# Set by stream.sh --source: $INPUT is then an http(s) URL to an MP4, HLS, or
# DASH stream instead of the mounted /media/input.mp4. ffmpeg reads all three
# natively; lib/probe-source.mjs checks the URL is readable before the relay
# starts, and picks the streams to publish. A local file has one video and one
# audio stream, so the defaults below keep its pipelines exactly as they were.
FFMPEG_SOURCE_ARGS=(-v quiet -stream_loop -1)
SOURCE_OPTS=()
SOURCE_V="v:0"
SOURCE_A="a:0"
COPY_ARGS=(-c copy)
FMP4_COPY_ARGS=()
case "$INPUT" in
    http://*|https://*)
        if [ "$SSAI" = true ]; then
            echo "--ssai-mode needs a local file: it cuts the content at fixed offsets, which a live or remote source can't guarantee." >&2
            exit 1
        fi
        echo "Probing source $INPUT..." >&2
        PROBE=$(node /usr/local/bin/lib/probe-source.mjs "$INPUT") || exit 1
        read -r SOURCE_V V_CODEC SOURCE_A A_CODEC SOURCE_FORMAT SOURCE_DURATION <<< "$PROBE"
        if [ "$SOURCE_DURATION" = live ]; then SOURCE_KIND=live; else SOURCE_KIND="on demand, ${SOURCE_DURATION}s"; fi
        echo "Source: $SOURCE_FORMAT ($SOURCE_KIND); video stream #$SOURCE_V ($V_CODEC), audio stream #$SOURCE_A ($A_CODEC)" >&2

        # Played once, not looped: ffmpeg can't seek an HLS stream back to its
        # start, so a looped VOD would stop there anyway. A live source never
        # ends; when a VOD one does, so does this run. Errors stay visible: unlike
        # a local file, a remote source can fail mid-run.
        FFMPEG_SOURCE_ARGS=(-v error)

        # Keep the whitelist in sync with lib/probe-source.mjs. -rw_timeout (in
        # microseconds) ends the run when a request to the source gets no answer,
        # instead of hanging.
        SOURCE_OPTS=(-protocol_whitelist "http,https,tcp,tls,crypto" -rw_timeout 15000000)
        # An HLS/DASH ladder carries every variant; mapping only the picked streams
        # also keeps ffmpeg from downloading the variants it doesn't use.
        COPY_ARGS=(-map "0:$SOURCE_V" -map "0:$SOURCE_A")
        # Every browser decodes H.264/AAC, so that's copied as-is; anything else
        # (HEVC, AC-3, ...) is re-encoded to it.
        if [ "$V_CODEC" = h264 ] && [ "$A_CODEC" = aac ]; then
            COPY_ARGS+=(-c copy)
            # HLS over MPEG-TS carries AAC in ADTS framing, which the fMP4 muxer
            # refuses; aac_adtstoasc unwraps it, and leaves AAC that's already
            # MP4-framed (e.g. from DASH) untouched. fMP4 output only: CSAI's
            # MPEG-TS output wants ADTS as it is.
            FMP4_COPY_ARGS=(-bsf:a aac_adtstoasc)
        else
            echo "Source is not H.264/AAC: re-encoding it to H.264/AAC." >&2
            COPY_ARGS+=(
                -c:v libx264 -preset veryfast -g 50 -keyint_min 50 -sc_threshold 0 -pix_fmt yuv420p
                -c:a aac -profile:a aac_low -b:a 128k
            )
        fi
        ;;
esac

write_relay_config() {
    local auth='public = "**"'
    if [ -n "${MOQ_LAB_AUTH_KEY:-}" ]; then
        # The relay doesn't check tokens itself: it asks an auth server for each new
        # session, and `moq auth serve` checks the JWT against the key. Like the
        # dashboard server, it is not in the cleanup traps: it lives as long as the
        # container.
        printf '%s' "$MOQ_LAB_AUTH_KEY" > /tmp/auth.jwk
        moq auth serve --key /tmp/auth.jwk --listen 127.0.0.1:4440 &
        auth='url = "http://127.0.0.1:4440/"'
    fi
    cat > /tmp/relay.toml <<EOF
[listen]
bind = "[::]:${PORT}"
tls.generate = ["localhost"]

[web.http]
listen = "[::]:${PORT}"

[auth]
${auth}

# Read by the dashboard's Relay card. [stats] turns on the relay's traffic
# counters: without it, /metrics has no bytes, viewers, or sessions. It also
# publishes a small .stats/node broadcast, which this sandbox does not read.
[internal]
listen = "${RELAY_INTERNAL}"

[stats]
enabled = true
EOF
    if [ -n "$DVR" ]; then
        printf '\n# stream.sh --dvr: keep past groups for this long.\n[cache]\nduration = "%ss"\n' "$DVR" >> /tmp/relay.toml
    fi
}

# With --dvr, one headless subscriber stays on the broadcast for the whole run.
# The relay only caches the tracks someone is subscribed to: with no viewer, a
# FETCH goes back to the publisher (moq-cli), which keeps its own groups for 30s
# only. Like the HLS bridge, it lives as long as the container, and it tries
# again until the broadcast is announced.
start_dvr_keeper() {
    [ -n "$DVR" ] || return 0
    while true; do
        moq --connect "$RELAY_URL" --broadcast "$BROADCAST" export fmp4 > /dev/null 2>&1 || true
        sleep 1
    done &
    echo "DVR: the relay keeps ${DVR}s of past groups of '$BROADCAST'." >&2
}

# Usage: run_edge N PORT. Keeps edge relay N running until the container stops.
# The dashboard's "Stop edge" button creates /tmp/moq-lab-edgeN.stopped and kills
# the PID in /tmp/moq-lab-edgeN.pid (dashboard/server/relay.mjs uses the same
# names); this loop then waits until the file is gone ("Start edge"). An edge
# that crashes also comes back by itself, as a real CDN server would.
run_edge() {
    local n="$1" port="$2" config="/tmp/relay-edge$1.toml" pid
    # The origin's config (same auth, same stats) on the edge's own ports, plus
    # [cluster]: the edge dials the origin and keeps that link open, and redials
    # when it drops. http:// works like it does for `moq --connect`: the edge
    # reads the origin's self-signed certificate fingerprint from
    # /certificate.sha256 and pins it. With --auth, the publish token (publish and
    # subscribe on every path) lets the edge in.
    sed -e "s/\[::\]:${PORT}\"/[::]:${port}\"/" -e "s/${RELAY_INTERNAL}/127.0.0.1:$((9101 + n))/" \
        /tmp/relay.toml > "$config"
    printf '\n[cluster]\nconnect = ["http://127.0.0.1:%s/%s"]\n' "$PORT" "$JWT_QUERY" >> "$config"
    while true; do
        if [ -f "/tmp/moq-lab-edge${n}.stopped" ]; then
            sleep 0.5
            continue
        fi
        echo "Cluster: edge ${n} on port ${port}, pulling from the origin on port ${PORT}." >&2
        # On SIGTERM a relay sends every session a GOAWAY and waits for them to
        # leave. 2s instead of the default 10s keeps "Stop edge" quick.
        moq-relay --drain-timeout 2s "$config" &
        pid=$!
        echo "$pid" > "/tmp/moq-lab-edge${n}.pid"
        wait "$pid" || true
        echo "Cluster: edge ${n} stopped." >&2
        sleep 0.5
    done
}

# Starts the relay (the origin, with --cluster) and the edges. Sets RELAY_PID and
# EDGE_PIDS for the cleanup traps.
EDGE_PIDS=()
start_relays() {
    write_relay_config
    moq-relay /tmp/relay.toml &
    RELAY_PID=$!
    local i
    for i in "${!EDGE_PORTS[@]}"; do
        run_edge "$((i + 1))" "${EDGE_PORTS[$i]}" &
        EDGE_PIDS+=($!)
    done
}

# Shared 5-rendition x264 ladder (240p/360p/480p/720p/1080p): reused as-is by
# the base pipeline, CSAI, and SSAI. Only the -map/-force_key_frames around it
# differ per mode, so those are added at each call site.
ABR_LADDER_FILTER_COMPLEX="[0:${SOURCE_V}]split=5[v0][v1][v2][v3][v4];[v0]scale=-2:240[v240];[v1]scale=-2:360[v360];[v2]scale=-2:480[v480];[v3]scale=-2:720[v720];[v4]scale=-2:1080[v1080]"
ABR_LADDER_ENCODE_ARGS=(
    -preset veryfast -g 50 -keyint_min 50 -sc_threshold 0
    -c:v:0 libx264 -profile:v:0 high -level:v:0 3.0 -pix_fmt:v:0 yuv420p -b:v:0 400k
    -c:v:1 libx264 -profile:v:1 high -level:v:1 3.1 -pix_fmt:v:1 yuv420p -b:v:1 800k
    -c:v:2 libx264 -profile:v:2 high -level:v:2 3.1 -pix_fmt:v:2 yuv420p -b:v:2 1500k
    -c:v:3 libx264 -profile:v:3 high -level:v:3 4.1 -pix_fmt:v:3 yuv420p -b:v:3 4M
    -c:v:4 libx264 -profile:v:4 high -level:v:4 4.1 -pix_fmt:v:4 yuv420p -b:v:4 8M
    -c:a aac -profile:a aac_low -b:a 128k
)

# Set by stream.sh --live: no file and no ffmpeg. moq-cli has its own RTMP and
# SRT listeners (`moq import rtmp|srt --listen`), so OBS or ffmpeg pushes
# straight into them, and they publish what arrives to the relay. Both bridge
# the same broadcast: each one announces it only while a push is connected, so
# use one protocol at a time. The ports inside the container are fixed;
# stream.sh maps the host ports to them.
if [ "${MOQ_LAB_LIVE:-}" = true ]; then
    echo "Starting relay on https://localhost:$PORT (broadcast=$BROADCAST, live ingest)" >&2

    start_relays

    LIVE_PIDS=()
    # Registered via trap below; ShellCheck's reachability check doesn't see it.
    # shellcheck disable=SC2329
    live_cleanup() {
        kill "$RELAY_PID" ${EDGE_PIDS[@]+"${EDGE_PIDS[@]}"} ${LIVE_PIDS[@]+"${LIVE_PIDS[@]}"} 2>/dev/null || true
    }
    trap live_cleanup EXIT
    trap 'live_cleanup; exit 0' INT TERM

    echo "Waiting for relay HTTP API..." >&2
    until curl -sf "http://127.0.0.1:${PORT}/announced${JWT_QUERY}" > /dev/null 2>&1; do
        sleep 0.5
    done

    # Same MoQ -> HLS bridge as the file modes below (stream.sh --compare-hls).
    # Like there, it lives as long as the container.
    if [ -n "${HLS_PORT:-}" ]; then
        moq --connect "$RELAY_URL" --broadcast "$BROADCAST" export hls --listen "127.0.0.1:${HLS_PORT}" &
    fi

    start_dvr_keeper

    moq --connect "$RELAY_URL" --broadcast "$BROADCAST" import ${IMPORT_ARGS[@]+"${IMPORT_ARGS[@]}"} rtmp --listen "[::]:1935" &
    LIVE_PIDS+=($!)
    moq --connect "$RELAY_URL" --broadcast "$BROADCAST" import ${IMPORT_ARGS[@]+"${IMPORT_ARGS[@]}"} srt --listen "[::]:9000" &
    LIVE_PIDS+=($!)

    echo "Relay ready. Waiting for a live push to '$BROADCAST':" >&2
    echo "  rtmp://localhost:${MOQ_LAB_RTMP_PORT:-1935}/live (any stream key)" >&2
    echo "  srt://localhost:${MOQ_LAB_SRT_PORT:-9000}?streamid=live (any stream id, but one is needed)" >&2

    # A listener only exits on an error (its port is taken, for example). Then
    # the run ends, so the problem is not hidden behind a silent relay.
    wait -n "${LIVE_PIDS[@]}" || true
    echo "A live ingest listener stopped; ending the run." >&2
    exit 1
fi

# Usage: run_until_signal COMMAND... Runs COMMAND in the background and waits
# for it. Why not in the foreground: bash runs an INT/TERM trap only after the
# foreground command ends. Without a TTY (stream.sh in CI or in the background),
# SIGINT reaches only this script (podman-init forwards it to its one child),
# not ffmpeg or moq, so the stream would never stop. `wait` returns as soon as
# a signal arrives, so the trap runs at once; when this script exits, the
# container ends and takes the rest with it.
run_until_signal() {
    "$@" &
    wait "$!"
}

# CSAI (client-side ad insertion signaling) publishes an extra SCTE-35 track
# alongside the same continuous content stream -- no ad video is interleaved,
# the client decides what to do with the Break Start/End cues. This is a
# separate pipeline from SSAI (which interleaves real ad video server-side)
# and from the base fmp4 stream below, so it's handled entirely on its own
# before either of those, leaving both untouched.
if [ "$CSAI" = true ]; then
    echo "Starting relay on https://localhost:$PORT (broadcast=$BROADCAST, abr-ladder=$ABR_LADDER, csai=true, ad-break-every=$AD_BREAK_EVERY, ad-break-length=$AD_BREAK_LENGTH, blackout-at=${BLACKOUT_AT:-off})" >&2

    start_relays

    # Registered via trap below and used before this block's own `exit 0`;
    # ShellCheck's reachability check doesn't see it.
    # shellcheck disable=SC2329
    csai_cleanup() { kill "$RELAY_PID" ${EDGE_PIDS[@]+"${EDGE_PIDS[@]}"} 2>/dev/null || true; }
    trap csai_cleanup EXIT
    trap 'csai_cleanup; exit 0' INT TERM

    echo "Waiting for relay HTTP API..." >&2
    until curl -sf "http://127.0.0.1:${PORT}/announced${JWT_QUERY}" > /dev/null 2>&1; do
        sleep 0.5
    done
    echo "Relay ready. Streaming '$BROADCAST' with a Break Start/End SCTE-35 track." >&2

    # Same rendition ladder as the base (non-ad) stream below, just muxed to
    # MPEG-TS instead of fmp4 so ts-injector.mjs can add the SCTE-35 PID.
    if [ "$ABR_LADDER" = true ]; then
        CSAI_FFMPEG_ARGS=(
            -filter_complex "$ABR_LADDER_FILTER_COMPLEX"
            -map "[v240]" -map "[v360]" -map "[v480]" -map "[v720]" -map "[v1080]" -map "0:$SOURCE_A"
            "${ABR_LADDER_ENCODE_ARGS[@]}"
        )
    else
        CSAI_FFMPEG_ARGS=("${COPY_ARGS[@]}")
    fi

    # In the background plus `wait`: see run_until_signal above.
    {
        ffmpeg -hide_banner "${FFMPEG_SOURCE_ARGS[@]}" -re "${SOURCE_OPTS[@]}" -i "$INPUT" \
            "${CSAI_FFMPEG_ARGS[@]}" \
            -f mpegts - |
            node /usr/local/bin/csai/ts-injector.mjs "$AD_BREAK_EVERY" "$AD_BREAK_LENGTH" \
                "$BLACKOUT_AT" "$BLACKOUT_LENGTH" "$BLACKOUT_ALT_UPID" |
            moq --connect "$RELAY_URL" --broadcast "$BROADCAST" import ts
    } &
    wait "$!"

    echo "Source ended." >&2
    exit 0
fi

if [ "$SSAI" = true ] && [ ! -f "$AD" ]; then
    warn "$AD not found inside container. Falling back to content-only stream."
    SSAI=false
fi

if [ "$SGAI" = true ] && [ ! -f "$AD" ]; then
    warn "$AD not found inside container. Falling back to content-only stream."
    SGAI=false
fi

# Re-encode the ad to match the content's resolution, frame rate, and sample rate.
# The concat filter breaks if the inputs have different formats. Run in background to hide the cost.
NORM_AD=/tmp/ad_normalized.mp4
PREP_PID=""
SGAI_PID=""
if [ "$SSAI" = true ] || [ "$SGAI" = true ]; then
    # Usage: probe_stream STREAM ENTRIES FORMAT. Keeps the first non-empty line:
    # an HLS ladder (--source) lists each stream again under its program.
    probe_stream() {
        ffprobe -v error "${SOURCE_OPTS[@]}" -select_streams "$1" \
            -show_entries "stream=$2" -of "$3" "$INPUT" | awk 'NF && !seen++'
    }
    V_SIZE=$(probe_stream "$SOURCE_V" width,height csv=s=x:p=0)
    V_FPS=$(probe_stream "$SOURCE_V" avg_frame_rate csv=p=0)
    A_RATE=$(probe_stream "$SOURCE_A" sample_rate csv=p=0)
    A_CH=$(probe_stream "$SOURCE_A" channels csv=p=0)

    echo "SSAI: normalizing ad to content profile (${V_SIZE} @ ${V_FPS} fps, ${A_RATE} Hz ${A_CH}ch)..." >&2
    ffmpeg -hide_banner -v quiet \
        -i "$AD" \
        -vf "scale=${V_SIZE/x/:},fps=${V_FPS}" \
        -c:v libx264 -preset ultrafast -g 50 -keyint_min 25 -sc_threshold 0 -pix_fmt yuv420p \
        -ar "$A_RATE" -ac "$A_CH" -c:a aac -profile:a aac_low -b:a 128k \
        "$NORM_AD" &
    PREP_PID=$!
fi

echo "Starting relay on https://localhost:$PORT (broadcast=$BROADCAST, abr-ladder=$ABR_LADDER, format=$FORMAT, ssai=$SSAI, sgai=$SGAI)" >&2

start_relays

cleanup() {
    kill "$RELAY_PID" ${EDGE_PIDS[@]+"${EDGE_PIDS[@]}"} 2>/dev/null || true
    [ -n "$PREP_PID" ] && kill "$PREP_PID" 2>/dev/null || true
    [ -n "$SGAI_PID" ] && kill "$SGAI_PID" 2>/dev/null || true
}
trap cleanup EXIT
trap 'cleanup; exit 0' INT TERM

echo "Waiting for relay HTTP API..." >&2
until curl -sf "http://127.0.0.1:${PORT}/announced${JWT_QUERY}" > /dev/null 2>&1; do
    sleep 0.5
done
echo "Relay ready. Streaming '$BROADCAST'." >&2

if { [ "$SSAI" = true ] || [ "$SGAI" = true ]; } && [ -n "$PREP_PID" ]; then
    if ! wait "$PREP_PID"; then
        echo "Ad normalization failed; falling back to content-only stream." >&2
        SSAI=false
        SGAI=false
    fi
    PREP_PID=""
fi

# MoQ -> HLS bridge for the dashboard's "MoQ vs HLS" view. It is a normal MoQ
# subscriber of the relay: it turns each group (one GOP) into one HLS segment and
# writes EXT-X-PROGRAM-DATE-TIME from the catalog's clock, which the dashboard
# uses for the HLS latency. Like the dashboard server, it lives as long as the
# container.
if [ -n "${HLS_PORT:-}" ]; then
    moq --connect "$RELAY_URL" --broadcast "$BROADCAST" export hls --listen "127.0.0.1:${HLS_PORT}" &
    echo "HLS: serving '$BROADCAST' at /hls/${BROADCAST}/master.m3u8 on the dashboard." >&2
fi

start_dvr_keeper

# Publishes the (looped) content video as a single MoQ broadcast. Shared by the
# plain path and SGAI mode, where content is published unspliced alongside a
# separately-published ad broadcast.
publish_content() {
    local broadcast="$1"

    if [ "$ABR_LADDER" = true ]; then
        FFMPEG_ARGS=(
            -filter_complex "$ABR_LADDER_FILTER_COMPLEX"
            -map "[v240]" -map "[v360]" -map "[v480]" -map "[v720]" -map "[v1080]" -map "0:$SOURCE_A"
            "${ABR_LADDER_ENCODE_ARGS[@]}"
        )
    elif [ "$FORMAT" = legacy ]; then
        # MPEG-TS wants AAC in ADTS framing, as HLS sources already send it, so
        # FMP4_COPY_ARGS (aac_adtstoasc) is left out.
        FFMPEG_ARGS=("${COPY_ARGS[@]}")
    else
        FFMPEG_ARGS=("${COPY_ARGS[@]}" "${FMP4_COPY_ARGS[@]}")
    fi

    # The muxer and the matching `moq import` input for each --format.
    #
    # cmaf: -frag_duration 1000 (1 ms) gives one fragment per sample. moq-cli 0.11+
    # refuses frag_every_frame: with audio and video it repeats a fragment's tfdt.
    #
    # legacy: -muxdelay 0 and -pes_payload_size 0 stop the MPEG-TS muxer from
    # holding frames back, as in moq-dev's own `import ts` example.
    local mux_args import_input
    if [ "$FORMAT" = legacy ]; then
        mux_args=(-f mpegts -muxdelay 0 -pes_payload_size 0 -)
        import_input=ts
    else
        mux_args=(-f mp4 -movflags cmaf+separate_moof+delay_moov+skip_trailer -frag_duration 1000 -)
        import_input=fmp4
    fi

    # The dashboard's ingest tap is a pure pass-through; it only sits in the pipe when
    # the dashboard is on, so the default pipeline stays exactly ffmpeg | moq.
    if [ -n "$DASHBOARD_PORT" ]; then
        ffmpeg -hide_banner "${FFMPEG_SOURCE_ARGS[@]}" -re "${SOURCE_OPTS[@]}" -i "$INPUT" \
            "${FFMPEG_ARGS[@]}" "${mux_args[@]}" |
            node /usr/local/bin/dashboard/server/ingest-tap.mjs "$import_input" |
            moq --connect "$RELAY_URL" --broadcast "$broadcast" import ${IMPORT_ARGS[@]+"${IMPORT_ARGS[@]}"} "$import_input"
    else
        ffmpeg -hide_banner "${FFMPEG_SOURCE_ARGS[@]}" -re "${SOURCE_OPTS[@]}" -i "$INPUT" \
            "${FFMPEG_ARGS[@]}" "${mux_args[@]}" |
            moq --connect "$RELAY_URL" --broadcast "$broadcast" import ${IMPORT_ARGS[@]+"${IMPORT_ARGS[@]}"} "$import_input"
    fi
}

if [ "$SSAI" = true ]; then
    CONTENT_DUR=$(ffprobe -v error -show_entries format=duration \
        -of default=noprint_wrappers=1:nokey=1 "$INPUT" | awk '{print int($1)}')
    SEGS_PER_PASS=$(( (CONTENT_DUR + AD_BREAK_EVERY - 1) / AD_BREAK_EVERY ))
    [ "$SEGS_PER_PASS" -lt 1 ] && SEGS_PER_PASS=1

    # Cap at 20 cycles per pass. Each ffmpeg input uses ~10 MB of decoder memory.
    # The while loop keeps the stream running across passes.
    N_CYCLES="$SEGS_PER_PASS"
    [ "$N_CYCLES" -gt 20 ] && N_CYCLES=20

    echo "SSAI: ${N_CYCLES} cycles per pass (content ${CONTENT_DUR}s, ad every ${AD_BREAK_EVERY}s, restart loop active)." >&2

    # SSAI has no --ad-break-length flag (unlike CSAI) -- the break's length is always the
    # normalized ad's own duration, so this overwrites the unused CSAI-only default from $8.
    AD_BREAK_LENGTH=$(ffprobe -v error -show_entries format=duration \
        -of default=noprint_wrappers=1:nokey=1 "$NORM_AD")
    CYCLE_DUR=$(awk "BEGIN{printf \"%.6f\", ${AD_BREAK_EVERY} + ${AD_BREAK_LENGTH}}")

    # Force a keyframe at every ad→content boundary so moq can start the new segment immediately.
    FORCE_KEY_TIMES=""
    for ((cycle=0; cycle<N_CYCLES; cycle++)); do
        T=$(awk "BEGIN{printf \"%.3f\", ${cycle} * ${CYCLE_DUR} + ${AD_BREAK_EVERY}}")
        FORCE_KEY_TIMES="${FORCE_KEY_TIMES:+${FORCE_KEY_TIMES},}${T}"
    done

    # Build inputs and filter graph dynamically. Each cycle gets two inputs:
    # a content segment and the normalized ad.
    #
    # realtime/arealtime go per-input so each segment throttles independently.
    # A single post-concat realtime would stall across all future inputs, causing long pauses.
    #
    # -filter_complex_script avoids hitting the shell command-line length limit.
    INPUT_ARGS=()
    FC_SCRIPT=/tmp/ssai_fc.txt
    CONCAT_PADS=""

    for ((cycle=0; cycle<N_CYCLES; cycle++)); do
        SEG_START=$(( (cycle % SEGS_PER_PASS) * AD_BREAK_EVERY ))
        C_IDX=$(( cycle * 2 ))
        A_IDX=$(( C_IDX + 1 ))
        INPUT_ARGS+=(-thread_queue_size 8 -ss "$SEG_START" -t "$AD_BREAK_EVERY" -i "$INPUT")
        INPUT_ARGS+=(-thread_queue_size 8 -i "$NORM_AD")
        CONCAT_PADS+="[vc${cycle}][ac${cycle}][va${cycle}][aa${cycle}]"
    done

    {
        for ((cycle=0; cycle<N_CYCLES; cycle++)); do
            C_IDX=$(( cycle * 2 ))
            A_IDX=$(( C_IDX + 1 ))
            printf "[%d:v]realtime,setpts=PTS-STARTPTS[vc%d];[%d:a]arealtime,asetpts=PTS-STARTPTS[ac%d];\n" \
                "$C_IDX" "$cycle" "$C_IDX" "$cycle"
            printf "[%d:v]realtime,setpts=PTS-STARTPTS[va%d];[%d:a]arealtime,asetpts=PTS-STARTPTS[aa%d];\n" \
                "$A_IDX" "$cycle" "$A_IDX" "$cycle"
        done

        if [ "$ABR_LADDER" = true ]; then
            printf "%sconcat=n=%d:v=1:a=1[vcat][acat];\n" \
                "$CONCAT_PADS" "$(( N_CYCLES * 2 ))"
            printf "[vcat]split=5[vs0][vs1][vs2][vs3][vs4];\n"
            printf "[vs0]scale=-2:240[v240];[vs1]scale=-2:360[v360];\n"
            printf "[vs2]scale=-2:480[v480];[vs3]scale=-2:720[v720];[vs4]scale=-2:1080[v1080]\n"
        else
            printf "%sconcat=n=%d:v=1:a=1[vout][aout]\n" \
                "$CONCAT_PADS" "$(( N_CYCLES * 2 ))"
        fi
    } > "$FC_SCRIPT"

    if [ "$ABR_LADDER" = true ]; then
        ENCODE_ARGS=(
            -map "[v240]" -map "[v360]" -map "[v480]" -map "[v720]" -map "[v1080]" -map "[acat]"
            -force_key_frames "${FORCE_KEY_TIMES}"
            "${ABR_LADDER_ENCODE_ARGS[@]}"
        )
    else
        ENCODE_ARGS=(
            -map "[vout]" -map "[aout]"
            -c:v libx264 -preset veryfast -g 50 -keyint_min 50 -sc_threshold 0
            -force_key_frames "${FORCE_KEY_TIMES}" -pix_fmt yuv420p
            -c:a aac -profile:a aac_low -b:a 128k
        )
    fi

    # In the background plus `wait`: see run_until_signal above.
    ssai_loop() {
        while true; do
            ffmpeg -hide_banner -v quiet \
                "${INPUT_ARGS[@]}" \
                -filter_complex_script "$FC_SCRIPT" \
                "${ENCODE_ARGS[@]}" \
                -f mp4 -movflags cmaf+separate_moof+delay_moov+skip_trailer -frag_duration 1000 - |
                node /usr/local/bin/ssai/impression-tracker.mjs "$AD_BREAK_EVERY" "$AD_BREAK_LENGTH" |
                moq --connect "$RELAY_URL" --broadcast "$BROADCAST" import fmp4 || true
            echo "SSAI: pass complete, restarting..." >&2
        done
    }
    run_until_signal ssai_loop
elif [ "$SGAI" = true ]; then
    # SGAI mode: content and ad are two fully independent MoQ broadcasts (no
    # splicing). sgai/ad-decisioning-publisher.mjs, started here in the
    # background, publishes the ad-break signaling on $EVENTS_BROADCAST. It also
    # starts a fresh, single-shot publish of $NORM_AD at the start of each ad
    # break, so the ad always starts at its own frame 0 instead of wherever a
    # continuously-looping stream happened to be. It starts only now, because
    # $NORM_AD must exist first. Its log goes to the same output as this script,
    # so it also shows in the dashboard.
    #
    # The ad break's length is the ad's real duration minus a small margin. The
    # margin only covers encode/publish/decode latency at the tail end, so the
    # AD_END signal doesn't arrive a beat after the ad's last frame (which would
    # freeze on that last frame for a moment). LC_NUMERIC=C: awk must print a
    # dot as the decimal separator, or Node's Number() can't parse it.
    AD_REAL_LENGTH=$(ffprobe -v error -show_entries format=duration \
        -of default=noprint_wrappers=1:nokey=1 "$AD")
    SGAI_AD_BREAK_LENGTH=$(LC_NUMERIC=C awk -v d="$AD_REAL_LENGTH" 'BEGIN { v = d - 0.5; if (v < 1) v = 1; print v }')
    echo "SGAI: ad is ${AD_REAL_LENGTH}s, ad break length ${SGAI_AD_BREAK_LENGTH}s." >&2

    SGAI_ARGS=(
        --url "$RELAY_URL"
        --content-broadcast "$BROADCAST"
        --ad-broadcast "$AD_BROADCAST"
        --events-broadcast "$EVENTS_BROADCAST"
        --ad-break-every "$AD_BREAK_EVERY"
        --ad-break-length "$SGAI_AD_BREAK_LENGTH"
        --ad-file "$NORM_AD"
    )
    if [ -n "$BLACKOUT_AT" ]; then
        SGAI_ARGS+=(--blackout-at "$BLACKOUT_AT" --blackout-length "$BLACKOUT_LENGTH")
        [ -n "$BLACKOUT_ALT_UPID" ] && SGAI_ARGS+=(--blackout-alt-upid "$BLACKOUT_ALT_UPID")
    fi
    [ "$PERSONALIZED_ADS" = true ] && SGAI_ARGS+=(--upid-token-template true)
    node /usr/local/bin/sgai/ad-decisioning-publisher.mjs "${SGAI_ARGS[@]}" &
    SGAI_PID=$!

    echo "SGAI: publishing content ('$BROADCAST'); ad ('$AD_BROADCAST') is published on-demand per ad break, signaling on '$EVENTS_BROADCAST'." >&2
    run_until_signal publish_content "$BROADCAST"
else
    run_until_signal publish_content "$BROADCAST"
fi
# Only reachable with --source: a local file loops forever.
echo "Source ended." >&2
