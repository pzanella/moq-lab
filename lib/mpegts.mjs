// Minimal MPEG-TS helpers shared by the pass-through proxies that sit before
// `moq import ts`: csai/ts-injector.mjs and, for `--format legacy` with the
// dashboard, dashboard/server/ingest-tap.mjs. Like lib/fmp4.mjs, this is
// deliberately narrow: it only finds each video frame's decode time.

export const TS_PACKET_SIZE = 188;
const SYNC_BYTE = 0x47;

// Offset of the payload within a TS packet, accounting for an optional
// adaptation field (video packets carrying a PCR use one). Returns -1 for
// adaptation-only packets (control byte 0x02), which carry no payload.
export function payloadStart(packet) {
    const adaptationFieldControl = (packet[3] >> 4) & 0x03;
    if (adaptationFieldControl === 0x01) return 4;
    if (adaptationFieldControl === 0x03) return 5 + packet[4];
    return -1;
}

// Reads a 33-bit PES timestamp (PTS or DTS) at `off`, per ISO/IEC 13818-1 sec. 2.4.3.6.
export function readTimestamp33(buf, off) {
    const b0 = buf[off];
    const b1 = buf[off + 1];
    const b2 = buf[off + 2];
    const b3 = buf[off + 3];
    const b4 = buf[off + 4];
    const hi = BigInt((b0 >> 1) & 0x07);
    const mid = BigInt(((b1 << 8) | b2) >> 1);
    const lo = BigInt(((b3 << 8) | b4) >> 1);
    return (hi << 30n) | (mid << 15n) | lo;
}

// Extracts the video decode timestamp from a PES packet header, in seconds.
// Prefers DTS (decode order, always monotonic -- what ssai/impression-tracker.mjs
// gets for free from fMP4's tfdt) over PTS (presentation order, which B-frames can
// make non-monotonic); DTS is only present when it differs from PTS, so falling
// back to PTS for PTS-only headers is exact, not an approximation.
export function extractVideoDecodeTime(payload) {
    if (payload.length < 14) return null;
    if (payload[0] !== 0x00 || payload[1] !== 0x00 || payload[2] !== 0x01) return null; // not a PES start
    const ptsDtsFlags = (payload[7] >> 6) & 0x03;
    if (ptsDtsFlags === 0) return null; // no timestamp in this header
    const hasDts = ptsDtsFlags === 0x03 && payload.length >= 19;
    const ts90k = readTimestamp33(payload, hasDts ? 14 : 9);
    return Number(ts90k) / 90000;
}

// PES stream_id 0xE0-0xEF is "video stream" (ISO/IEC 13818-1 table 2-22).
function isVideoPes(payload) {
    return payload.length >= 4 && payload[0] === 0x00 && payload[1] === 0x00 && payload[2] === 0x01 && (payload[3] & 0xf0) === 0xe0;
}

// Streaming reader: feed it TS bytes in any chunk size, and it calls
// onVideoTimestamp(seconds) with the decode time of each video frame.
//
// It looks at PES headers only, not at the PAT/PMT, so it needs no state
// about programs. It keeps to the first video PID it sees: on an --abr-ladder
// stream every rendition has the same timeline, so one is enough.
export class TsInspector {
    onVideoTimestamp = null;
    #leftover = Buffer.alloc(0);
    #videoPid = null;

    feed(chunk) {
        const buf = this.#leftover.length ? Buffer.concat([this.#leftover, chunk]) : chunk;
        let off = 0;
        while (off + TS_PACKET_SIZE <= buf.length) {
            if (buf[off] !== SYNC_BYTE) {
                // Lost sync: skip to the next sync byte instead of reading garbage.
                const next = buf.indexOf(SYNC_BYTE, off + 1);
                off = next === -1 ? buf.length : next;
                continue;
            }
            this.#packet(buf.subarray(off, off + TS_PACKET_SIZE));
            off += TS_PACKET_SIZE;
        }
        // A copy, so the caller's chunk can be reused or freed.
        this.#leftover = Buffer.from(buf.subarray(off));
    }

    #packet(packet) {
        const pusi = (packet[1] & 0x40) !== 0;
        if (!pusi) return;
        const pid = ((packet[1] & 0x1f) << 8) | packet[2];
        if (this.#videoPid !== null && pid !== this.#videoPid) return;
        const off = payloadStart(packet);
        if (off < 0 || off >= packet.length) return;
        const payload = packet.subarray(off);
        if (this.#videoPid === null) {
            if (!isVideoPes(payload)) return;
            this.#videoPid = pid;
        }
        const dts = extractVideoDecodeTime(payload);
        if (dts !== null) this.onVideoTimestamp?.(dts);
    }
}
