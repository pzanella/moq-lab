# Live ingest (`--live`)

`--live` needs no video file. The container waits for a live stream that you
push from OBS or ffmpeg, and publishes it to the relay as it arrives. Film
yourself and watch it come back through MoQ in real time.

```bash
./stream.sh --live --dashboard                           # broadcast live.hang
./stream.sh studio --live --rtmp-port 1936 --srt-port 9001   # broadcast studio.hang
```

It listens on two protocols. Both publish the same broadcast, so push with one
at a time:

| Protocol | URL to push to | Container format |
|---|---|---|
| RTMP | `rtmp://localhost:1935/live` (any stream key) | FLV, H.264 + AAC |
| SRT | `srt://localhost:9000?streamid=live` (any stream id, but one is needed) | MPEG-TS, H.264 + AAC |

No ffmpeg runs in the container for this. moq-cli 0.14.20 has its own RTMP and
SRT listeners ([RTMP](https://doc.moq.dev/bin/rtmp),
[SRT](https://doc.moq.dev/bin/srt) in the moq docs), so the container runs:

```bash
moq --connect http://127.0.0.1:4443/ --broadcast live.hang import rtmp --listen '[::]:1935'
moq --connect http://127.0.0.1:4443/ --broadcast live.hang import srt --listen '[::]:9000'
```

A listener announces the broadcast when a push connects, and ends it when the
push stops. The player then waits for the next push. The listeners have no
auth of their own (moq-cli does not check the stream key), so anyone who can
reach the port can publish. That is fine on your own machine.

**OBS settings** (Settings > Stream and Settings > Output, Advanced mode):

- Service: **Custom**. Server: `rtmp://localhost:1935/live`. Stream key:
  anything, for example `test`. For SRT, put
  `srt://localhost:9000?streamid=live` in Server and leave the key empty.
- Encoder: **x264** or a hardware **H.264** encoder. Audio: **AAC**.
- Keyframe interval: **1 s** (or 2 s). Each MoQ group starts at a keyframe,
  and a new viewer starts at the next one, so a short interval means a fast
  start. `0` (auto) can mean 8 s or more.
- For the lowest latency: Rate control CBR, x264 preset `veryfast`, tune
  `zerolatency`, and no B-frames (profile `baseline`, or `bframes=0`).

**ffmpeg** (a test pattern; use `-f avfoundation -i 0` on macOS or
`-f v4l2 -i /dev/video0` on Linux for a real camera):

```bash
# RTMP
ffmpeg -re -f lavfi -i testsrc=size=1280x720:rate=30 -f lavfi -i sine \
  -c:v libx264 -preset veryfast -tune zerolatency -g 30 -pix_fmt yuv420p -c:a aac \
  -f flv rtmp://localhost:1935/live/test

# SRT (your ffmpeg needs libsrt: check with `ffmpeg -protocols | grep srt`)
ffmpeg -re -f lavfi -i testsrc=size=1280x720:rate=30 -f lavfi -i sine \
  -c:v libx264 -preset veryfast -tune zerolatency -g 30 -pix_fmt yuv420p -c:a aac \
  -f mpegts 'srt://localhost:9000?streamid=live'
```

With `--dashboard`, a **Live ingest** card shows these URLs. The dashboard's
end-to-end latency stays empty in this mode: it needs the ingest clock of the
file pipeline, and here no process in the container sees the media before
`moq`. Not with `--source`, `--abr-ladder`, or the ad modes. The other flags
are not refused, but CI only tests `--live` alone.
