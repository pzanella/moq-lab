# Chaos scenarios (`scenario.mjs`)

`scenario.mjs` runs a repeatable test against a running stream: it adds and
removes headless viewers, switches network profiles, and stops and starts edge
relays, on a fixed timeline. While it runs, it reads the relay's numbers once
per second. At the end it writes a report and prints a short table.

It runs on your machine (not in the container) with plain Node.js, and it only
talks to the [dashboard](dashboard.md) API. So the stream must run with
`--dashboard`.

## Step by step

1. Start a stream with the dashboard. Pick the flags the scenario needs (see
   the table below):

   ```bash
   ./stream.sh bbb --dashboard --netem off     # for stadium and bad-network
   ./stream.sh bbb --dashboard --cluster       # for edge-failover
   ```

2. In a second terminal, run a scenario:

   ```bash
   node scenario.mjs stadium
   ```

   Options:

   - `--dashboard URL`: the dashboard address (default `http://localhost:8080`).
   - `--out FILE`: the report file (default `scenario-<name>.json`). The CSV
     goes next to it, with `.csv` in place of `.json`.
   - `--list`: show the scenarios.

3. Open `http://localhost:8080` too, if you want to watch the charts move.

Each step prints one line when it runs. `Ctrl+C` stops the run: the script
stops its viewers, starts any stopped edge, and puts the network profile
back. It does the same at the normal end, so a scenario leaves the stream as
it found it.

## Scenarios

| Name | Needs | Length | What happens |
|---|---|---|---|
| `smoke` | nothing | 30 s | 5 viewers join, then leave. CI runs this one. |
| `stadium` | `--netem` | 100 s | 0, 10, 25, then 50 viewers. Then the network is `congested` for 20 s, then `off`. Then all viewers leave. |
| `edge-failover` | `--cluster` | 60 s | 20 viewers on two edges. Edge 1 stops at 15 s and starts again at 35 s. |
| `bad-network` | `--netem` | 85 s | 10 viewers, while the network goes through `mobile`, `lossy`, `congested`, `satellite`, and `off`. |

The script reads `/api/config` before it starts. If the stream does not have
what the scenario needs, it stops with a clear message, for example:

```
scenario edge-failover: can't run on this stream:
  - needs a relay cluster: start the stream with ./stream.sh ... --cluster --dashboard
```

The scenarios are small data in `lib/scenario.mjs`. To add one, copy an entry
of `SCENARIOS`: each step has a time `at` (seconds from the start) and one
action (`viewers`, `netem`, or `edge` with `running`). The unit tests check
that every scenario is valid.

## The report

The JSON report has:

- `scenario`, `description`, `startedAt`, `durationSeconds`, and `stream`
  (broadcast, mode, cluster, netem profile at the start);
- `steps`: one entry per step, with `at`, `until`, `action`, `samples`, and
  `min`/`avg`/`max` of `subscribers`, `egressMbps`, `ingressMbps`, and
  `fanout`. An edge stop also has `recoverySeconds`;
- `samples`: every 1-second sample. The CSV has the same samples.

What the numbers mean:

- **subscribers**: subscriber sessions on the relay. With `--cluster`, the sum
  over the edges, because the viewers are there.
- **egress / ingress**: media out of and into the relay, in Mbit/s. With
  `--cluster`, egress is the sum over the edges (what reaches the viewers),
  and ingress is the origin's (what the publisher sends in). The sample also
  keeps the origin's own egress (`originEgress`).
- **fan-out**: egress divided by ingress: how many copies go out for each
  copy that comes in. With 50 viewers it is about 50. Right after viewers join
  it can be a bit higher, because each new viewer first gets the current group
  from its start.
- **recoverySeconds**: after an edge stop, the time until the subscriber count
  is back to what it was before the stop. The count must drop first; if it
  never comes back in that step, the value is `null` (`never` in the table).

A local run on a MacBook with Podman (640x360 test clip, about 1.1 Mbit/s):

```
time     step             subscribers min/avg/max  egress Mbps  ingress Mbps  fan-out  recovery
0-10s    viewers 0        0/0/0                    0            0             -
10-20s   viewers 10       0/9/10                   18.23        1.82          10x
20-30s   viewers 25       10/23.5/25               26.56        1.1           24.29x
30-45s   viewers 50       25/48.33/50              64.75        1.14          56.54x
45-65s   netem congested  50/50/50                 56           1.12          50x
65-80s   netem off        50/50/50                 56.27        1.13          50x
80-100s  viewers 0        0/2.5/50                 3.13         0.06          50x
```

With `edge-failover`, the viewers of edge 1 were back on edge 2 after about
2 seconds.

## Limits

- The headless viewers connect on the container's loopback, so `--netem`
  does not shape them (see [Network lab](network-lab.md)). In `stadium` and
  `bad-network`, the relay numbers stay about the same when the profile
  changes. The network change shows in the browser: open the dashboard and
  watch RTT, bitrate, and latency on its own session.
- All relays and viewers run in one container, so the numbers show how MoQ
  fans out, not real capacity. A busy laptop can make them noisy.
- The script uses the same API as the dashboard page. Don't press the
  viewer or edge buttons in the page while a scenario runs.
