import assert from "node:assert/strict";
import { test } from "node:test";
import { extractVideoDecodeTime, payloadStart, TS_PACKET_SIZE, TsInspector } from "../lib/mpegts.mjs";

// Writes a 33-bit PES timestamp with the given 4-bit prefix (ISO/IEC 13818-1 sec. 2.4.3.6).
function timestamp(prefix, ts90k) {
    const t = BigInt(ts90k);
    return Buffer.from([
        (prefix << 4) | (Number((t >> 30n) & 0x07n) << 1) | 1,
        Number((t >> 22n) & 0xffn),
        (Number((t >> 15n) & 0x7fn) << 1) | 1,
        Number((t >> 7n) & 0xffn),
        (Number(t & 0x7fn) << 1) | 1,
    ]);
}

// A PES header with PTS, and DTS when given.
function pes(streamId, pts90k, dts90k) {
    const hasDts = dts90k !== undefined;
    const fields = hasDts
        ? Buffer.concat([timestamp(0x3, pts90k), timestamp(0x1, dts90k)])
        : timestamp(0x2, pts90k);
    return Buffer.concat([
        Buffer.from([0x00, 0x00, 0x01, streamId, 0x00, 0x00, 0x80, hasDts ? 0xc0 : 0x80, fields.length]),
        fields,
        Buffer.alloc(8, 0xaa), // a little payload
    ]);
}

// One 188-byte packet that starts a PES (payload_unit_start_indicator set).
function packet(pid, payload) {
    const buf = Buffer.alloc(TS_PACKET_SIZE, 0xff);
    buf[0] = 0x47;
    buf[1] = 0x40 | ((pid >> 8) & 0x1f);
    buf[2] = pid & 0xff;
    buf[3] = 0x10; // payload only
    payload.copy(buf, 4);
    return buf;
}

test("payloadStart skips the adaptation field and rejects adaptation-only packets", () => {
    const buf = Buffer.alloc(TS_PACKET_SIZE);
    buf[3] = 0x10;
    assert.equal(payloadStart(buf), 4);
    buf[3] = 0x30;
    buf[4] = 7;
    assert.equal(payloadStart(buf), 12);
    buf[3] = 0x20;
    assert.equal(payloadStart(buf), -1);
});

test("extractVideoDecodeTime prefers DTS and falls back to PTS", () => {
    assert.equal(extractVideoDecodeTime(pes(0xe0, 9000, 4500)), 0.05);
    assert.equal(extractVideoDecodeTime(pes(0xe0, 90000)), 1);
    assert.equal(extractVideoDecodeTime(Buffer.from([1, 2, 3])), null);
});

test("TsInspector reports the first video PID only, across chunk borders", () => {
    const stream = Buffer.concat([
        packet(0x101, pes(0xc0, 1000)), // audio: ignored
        packet(0x100, pes(0xe0, 90000)),
        packet(0x102, pes(0xe1, 45000)), // a second video rendition: ignored
        packet(0x100, pes(0xe0, 93000, 90000)),
    ]);
    const seen = [];
    const inspector = new TsInspector();
    inspector.onVideoTimestamp = (secs) => seen.push(secs);
    // Odd chunk sizes, so packets are cut in the middle.
    for (let off = 0; off < stream.length; off += 100) inspector.feed(stream.subarray(off, off + 100));
    assert.deepEqual(seen, [1, 1]);
});

test("TsInspector resyncs after junk bytes", () => {
    const seen = [];
    const inspector = new TsInspector();
    inspector.onVideoTimestamp = (secs) => seen.push(secs);
    inspector.feed(Buffer.concat([Buffer.from([0x00, 0x01, 0x02]), packet(0x100, pes(0xe0, 180000))]));
    assert.deepEqual(seen, [2]);
});
