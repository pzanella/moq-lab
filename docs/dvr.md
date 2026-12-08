# Rewind (DVR) (`--dvr`)

MoQ has two ways to read a track. A **SUBSCRIBE** follows the live edge: the
relay sends each new group as it arrives. A **FETCH** asks for one group by
its number, also an old one, as long as the relay still has it. `--dvr`
makes the relay keep more of the past, so you can see both:

```bash
./stream.sh bbb --dashboard --dvr        # keep 60 s of past groups
./stream.sh bbb --dashboard --dvr 120    # keep 120 s
```

In the dashboard, the player card gets a **Rewind** panel:

- **◀ 10 s** plays 10 s further behind live (up to the window minus 5 s),
  **Live** goes back to the live edge, and **Behind live** shows how far
  behind the picture really is. The player subscribes again with a longer
  delay (`<moq-watch delay="10000ms">`). `@moq/watch` 0.6.6 uses that delay
  as the max age of its subscription, so the relay first sends the past groups
  it still has, and playback starts right away from an older group.
- **Fetch a past group** gets the group 5 groups before the live one with a
  FETCH, over the relay's HTTP API (`/fetch/<broadcast>/<track>?group=N`),
  and shows its number, size, time, and when. A `404` means the relay no
  longer has it.

You can also fetch a group yourself (groups count from 0, one per keyframe
interval):

```bash
curl -s -o /dev/null -w '%{http_code} %{size_download}\n' \
  'http://localhost:4443/fetch/bbb.hang/0.m4s?group=3'
```

How it works (moq-cli 0.14.20, moq-relay 0.17.19). Two settings decide how long
a past group stays, and `--dvr N` sets both to N seconds:

- [`moq import --max-age`](https://github.com/moq-dev/moq/blob/moq-cli-v0.14.20/rs/moq-cli/src/args.rs):
  the retention the publisher declares on its media tracks, in media time.
  The default is hang's 30 s.
- the relay's [`[cache] duration`](https://github.com/moq-dev/moq/blob/moq-relay-v0.17.19/rs/moq-relay/src/cache.rs):
  a wall-clock limit. A group that nobody read or wrote for that long is
  dropped, whatever the track asks. The default is also 30 s.

The relay only caches the tracks someone subscribes to. So with `--dvr`, the
container also runs one headless subscriber (`moq export fmp4`) for the whole
run. Without it, a FETCH with no viewer goes back to the publisher, which
keeps its own groups for 30 s only.

Limits:

- Without `--dvr`, the relay already keeps about 30 s, so a short rewind
  also works there. `--dvr` is for more than that.
- Each rewind or **Live** click starts a new player session: the picture
  stops for a moment. `@moq/watch` can't seek inside a running subscription.
- The window is a maximum, not a promise: a group can drop out earlier if the
  relay runs out of memory (`[cache] capacity`, not set here).
- Base stream (also with `--live`) only, not with the ad modes. With
  `--cluster`, the headless subscriber reads from the origin; the edges keep
  only what their own viewers read.
