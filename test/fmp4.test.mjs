import assert from "node:assert/strict";
import { test } from "node:test";
import { boxHeader, FMP4Inspector, parseMoofDecodeTime, parseMoov } from "../lib/fmp4.mjs";

function box(type, ...parts) {
    const body = Buffer.concat(parts);
    const head = Buffer.alloc(8);
    head.writeUInt32BE(8 + body.length, 0);
    head.write(type, 4, "ascii");
    return Buffer.concat([head, body]);
}

function u32(...values) {
    const buf = Buffer.alloc(4 * values.length);
    values.forEach((v, i) => {
        buf.writeUInt32BE(v, 4 * i);
    });
    return buf;
}

// Version 0 boxes with only the fields fmp4.mjs reads.
function trak(trackId, timescale, handler) {
    const tkhd = box("tkhd", u32(0, 0, 0, trackId));
    const mdhd = box("mdhd", u32(0, 0, 0, timescale));
    const hdlr = box("hdlr", u32(0, 0), Buffer.from(handler));
    return box("trak", tkhd, box("mdia", mdhd, hdlr));
}

function moof(trackId, decodeTime) {
    return box("moof", box("traf", box("tfhd", u32(0, trackId)), box("tfdt", u32(0, decodeTime))));
}

const MOOV = box("moov", trak(1, 48000, "soun"), trak(2, 90000, "vide"));

test("boxHeader reads the 32-bit and the 64-bit size", () => {
    assert.deepEqual(boxHeader(box("free"), 0), { size: 8, headerSize: 8 });
    const large = Buffer.concat([u32(1), Buffer.from("mdat"), u32(0, 20), Buffer.alloc(4)]);
    assert.deepEqual(boxHeader(large, 0), { size: 20, headerSize: 16 });
    assert.equal(boxHeader(large.subarray(0, 12), 0), null, "incomplete large box");
});

test("parseMoov finds the timescales and the video track", () => {
    const { timescales, videoTrackId } = parseMoov(MOOV.subarray(8));
    assert.equal(videoTrackId, 2);
    assert.deepEqual([...timescales], [[1, 48000], [2, 90000]]);
});

test("parseMoofDecodeTime reads tfdt for the right track only", () => {
    const body = moof(2, 180000).subarray(8);
    assert.equal(parseMoofDecodeTime(body, 2), 180000);
    assert.equal(parseMoofDecodeTime(body, 1), null);
});

test("FMP4Inspector reports video time in seconds, even with data split in small chunks", () => {
    const seen = [];
    let track;
    const inspector = new FMP4Inspector({ onVideoTrack: (id, timescale) => (track = { id, timescale }) });
    inspector.onVideoTimestamp = (secs) => seen.push(secs);

    const mdat = box("mdat", Buffer.alloc(1000));
    const stream = Buffer.concat([box("ftyp", Buffer.from("isom")), MOOV, moof(2, 90000), mdat, moof(2, 270000), mdat]);
    for (let i = 0; i < stream.length; i += 7) inspector.feed(stream.subarray(i, i + 7));

    assert.deepEqual(track, { id: 2, timescale: 90000 });
    assert.deepEqual(seen, [1, 3]);
});
