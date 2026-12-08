# Stream from a URL (MP4, HLS, DASH)

Instead of a file in `assets/`, pass `--source URL` to publish an existing
stream over MoQ. The URL can point to:

- an **MP4** file over HTTP(S),
- an **HLS** playlist (`.m3u8`), on demand or live,
- a **DASH** manifest (`.mpd`), on demand or live.

```bash
# HLS (the broadcast is called live.hang)
./stream.sh --source https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8

# DASH, with your own broadcast name (bbb.hang)
./stream.sh bbb --source https://dash.akamaized.net/akamai/bbb_30fps/bbb_30fps.mpd

# An MP4 file, as a 5-rendition ABR ladder
./stream.sh trailer --source https://media.w3.org/2010/05/sintel/trailer.mp4 --abr-ladder
```

With `--source`, `<name>` only names the broadcast (`<name>.hang`). It
defaults to `live`. No file in `assets/` is needed.

How it works:

- Before the relay starts, the container reads the URL with `ffprobe`
  (`lib/probe-source.mjs`). If the URL can't be read, or has no video and
  audio, the run stops with the reason:

  ```
  cannot read the source: https://example.com/live.m3u8: Server returned 404 Not Found
  ```

- HLS and DASH streams often have several variants (a ladder). Only one is
  published: the one with the **highest resolution**, with its own audio
  track. ffmpeg only downloads that variant. Add `--abr-ladder` to make the
  usual 5 renditions from it.
- **H.264 video with AAC audio is copied as-is.** Anything else (for example
  HEVC or AC-3) is re-encoded to H.264/AAC, so every browser can play it.
- The startup log shows what was picked:

  ```
  Source: hls (on demand, 634.6s); video stream #9 (h264), audio stream #8 (aac)
  ```

- **The source plays once.** A live stream goes on until you press `Ctrl+C`.
  An on-demand stream (MP4, HLS, or DASH VOD) ends the run when it ends
  (`Source ended.`) — unlike a local file, it isn't looped.
- Only `http://` and `https://` URLs are accepted, and ffmpeg may only use
  network protocols (`http`, `https`, `tcp`, `tls`, `crypto` for AES-128
  HLS). A playlist can't make it read a local file. If a request to the
  source gets no answer for 15 seconds, the run ends.

`--source` works with `--abr-ladder`, `--csai-mode`, `--sgai-mode`, `--auth`,
and `--dashboard`. It doesn't work with `--ssai-mode`: SSAI cuts the content
into parts at fixed times, which needs a local file.
