import { ingestUrls } from "../lib/live.js";
import { Card } from "./Card.jsx";

// stream.sh --live: where to push the stream from OBS or ffmpeg. The player
// above waits until a push arrives.
export function LiveIngest({ live }) {
    const urls = ingestUrls(window.location.hostname, live);
    return (
        <Card title="Live ingest" subtitle="Push H.264/AAC from OBS or ffmpeg. Use one protocol at a time.">
            <dl className="grid gap-3 font-mono text-xs md:grid-cols-2">
                <div className="flex flex-col gap-1 rounded-lg border border-line bg-surface-2/60 p-3">
                    <dt className="font-sans text-[11px] font-medium tracking-wider text-ink-3 uppercase">RTMP</dt>
                    <dd className="break-all text-ink">{urls.rtmp}</dd>
                    <dd className="font-sans text-[11px] text-ink-3">OBS: Service Custom, any stream key</dd>
                </div>
                <div className="flex flex-col gap-1 rounded-lg border border-line bg-surface-2/60 p-3">
                    <dt className="font-sans text-[11px] font-medium tracking-wider text-ink-3 uppercase">SRT</dt>
                    <dd className="break-all text-ink">{urls.srt}</dd>
                    <dd className="font-sans text-[11px] text-ink-3">MPEG-TS; any stream id, but one is needed</dd>
                </div>
            </dl>
        </Card>
    );
}
