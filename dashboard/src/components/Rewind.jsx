import { useState } from "react";
import { maxRewind, pastGroup, fetchPath, rewind } from "../lib/dvr.js";
import { DASH, fixed } from "../lib/format.js";

const MAX_FETCHES = 6;
// How many groups before the live one "Fetch a past group" asks for.
const FETCH_BACK = 5;

// stream.sh --dvr, next to the player. Two ways to read the past from the relay:
// - "◀ 10 s" / "Live" change how far behind live the player plays. The player
//   SUBSCRIBEs again with a longer max age, so the relay first sends the past
//   groups it still has, then the live ones.
// - "Fetch a past group" asks for one old group with a FETCH (over the relay's
//   HTTP /fetch), the way a DVR or a segmented (HLS-like) player gets history.
export function Rewind({ dvr, behind, onBehind, measured, video }) {
    const [fetches, setFetches] = useState([]);
    const [busy, setBusy] = useState(false);
    const max = maxRewind(dvr);
    const group = pastGroup(video?.group ?? null, FETCH_BACK);

    async function fetchGroup() {
        if (group === null || !video?.rendition) return;
        setBusy(true);
        const started = performance.now();
        let entry;
        try {
            const res = await fetch(fetchPath(video.rendition, group));
            const bytes = res.ok ? (await res.arrayBuffer()).byteLength : null;
            entry = { group, status: res.status, bytes, ms: performance.now() - started };
        } catch (err) {
            entry = { group, status: err.message, bytes: null, ms: null };
        }
        setFetches((prev) => [{ ...entry, at: Date.now() }, ...prev].slice(0, MAX_FETCHES));
        setBusy(false);
    }

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-col gap-1 rounded-lg border border-line bg-surface-2/60 p-3">
                <span className="text-[11px] font-medium tracking-wider text-ink-3 uppercase">Behind live</span>
                <span className="font-mono text-xl text-ink tabular-nums">
                    {measured === null ? DASH : fixed(measured, 1)}
                    {measured !== null && <span className="ml-1 text-xs text-ink-3">s</span>}
                </span>
                <span className="text-[11px] text-ink-3">
                    Target {behind === 0 ? "live edge" : `${behind} s`} · the relay keeps {dvr} s
                </span>
            </div>
            <div className="flex gap-2">
                <button
                    type="button"
                    disabled={behind >= max}
                    onClick={() => onBehind(rewind(behind, dvr))}
                    className="rounded-md border border-line bg-surface-2 px-2.5 py-1 text-xs text-ink-2 hover:text-ink disabled:opacity-40"
                >
                    ◀ 10 s
                </button>
                <button
                    type="button"
                    disabled={behind === 0}
                    onClick={() => onBehind(0)}
                    className="rounded-md border border-line bg-surface-2 px-2.5 py-1 text-xs text-ink-2 hover:text-ink disabled:opacity-40"
                >
                    Live
                </button>
            </div>
            <p className="text-[11px] text-ink-3">
                The player subscribes again and starts from an older group. It can go back {max} s: the relay
                keeps {dvr} s, minus a small margin for the oldest group.
            </p>

            <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-ink-2">
                    FETCH group {group ?? DASH}
                    <span className="text-ink-3"> (live {video?.group ?? DASH} − {FETCH_BACK})</span>
                </span>
                <button
                    type="button"
                    disabled={busy || group === null}
                    onClick={fetchGroup}
                    className="rounded-md border border-line bg-surface-2 px-2.5 py-1 text-xs text-ink-2 hover:text-ink disabled:opacity-40"
                >
                    Fetch a past group
                </button>
            </div>
            <ol className="flex flex-col divide-y divide-line rounded-lg border border-line bg-surface-2/60 font-mono text-xs">
                {fetches.length === 0 && <li className="px-3 py-2 text-ink-3">No fetch yet</li>}
                {fetches.map((f) => (
                    <li key={f.at} className="flex justify-between gap-3 px-3 py-2">
                        <span className="text-ink-2">
                            group {f.group} · {f.status === 404 ? "404 (no longer in the relay)" : f.status}
                        </span>
                        <span className="shrink-0 text-ink-3">
                            {f.bytes === null ? DASH : `${fixed(f.bytes / 1024, 0)} KB`} ·{" "}
                            {f.ms === null ? DASH : `${fixed(f.ms, 0)} ms`} ·{" "}
                            {new Date(f.at).toLocaleTimeString()}
                        </span>
                    </li>
                ))}
            </ol>
        </div>
    );
}
