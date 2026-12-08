# Media formats (`--format`)

Every MoQ broadcast here has a **catalog** (the list of tracks) and puts each
media frame in a **container**. The catalog says which container each track
uses (`container.kind` in hang's `catalog.json`, `packaging` in MSF). There
are three containers:

| Container | What a frame is | Spec | This sandbox |
|---|---|---|---|
| `legacy` | a timestamp + the raw codec data. The smallest. | hang, moq-dev's own format ([draft-lcurley-moq-hang](https://doc.moq.dev/concept/hang)), not an IETF draft | `--format legacy` |
| `cmaf` | a CMAF fragment (`moof` + `mdat`), like HLS/DASH segments | [draft-ietf-moq-cmsf](https://datatracker.ietf.org/doc/draft-ietf-moq-cmsf/) (CMAF packaging for MSF) | `--format cmaf`, the default |
| `loc` | a few properties + the raw codec data | [draft-ietf-moq-loc](https://datatracker.ietf.org/doc/draft-ietf-moq-loc/), the packaging of [draft-ietf-moq-msf](https://datatracker.ietf.org/doc/draft-ietf-moq-msf/) | not supported |

```bash
./stream.sh bbb                           # cmaf (the default)
./stream.sh bbb --format legacy           # legacy
./stream.sh bbb --format legacy --abr-ladder
```

How it works with moq-cli 0.14.20:

- `moq import` has **no flag** for the container. It picks it from its
  input: fMP4 into `moq import fmp4` gives `cmaf`, MPEG-TS into `moq import
  ts` gives `legacy`. So `--format` changes what ffmpeg writes and which
  `moq import` reads it.
- `--format cmaf` is what this sandbox always published, so the default
  stream did not change.
- `--format loc` stops with an error: no `moq import` input writes LOC. In
  moq-dev's tools, only the GStreamer plugin can (`container=loc`).
- Every format also gets an **MSF catalog**: `moq import` always publishes
  the same catalog twice, as hang (`catalog.json`) and as MSF draft-01
  (`catalog`). MSF's `packaging` is `cmaf` or `legacy` (`legacy` is
  moq-dev's own value; the MSF draft only defines `loc` and `cmaf`).
- The dashboard player (`@moq/watch` 0.6.6) plays all three containers.
  The dashboard reads the container from the catalog and shows it in the
  header (**Format**) and in the **Media stream** card. A container that
  `@moq/watch` can't play is shown in red, not hidden.
- `--format` only works with the base stream: the ad modes each need one
  input (SSAI and SGAI use fMP4, CSAI uses MPEG-TS for its SCTE-35 track,
  so CSAI is always `legacy`). `--live` refuses it too: moq-cli's RTMP and
  SRT listeners pick the container themselves, and both write `legacy`.
  `--abr-ladder`, `--dashboard`, and
  `--compare-hls` are tested with both formats. `--source` feeds the same
  ffmpeg command. `--auth`, `--netem`, and `--cluster` only touch the relay,
  which never reads the container.

Check it with the [relay HTTP API](relay-http-api.md):

```bash
curl -s http://localhost:4443/fetch/bbb.hang/catalog.json | jq '.video.renditions[].container.kind'
curl -s http://localhost:4443/fetch/bbb.hang/catalog | jq '.tracks[].packaging'
```
