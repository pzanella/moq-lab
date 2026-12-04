// Unit checks for the SCTE-35 encoder. The full field-by-field check against an
// independent decoder is csai/scte35.ci-check.mjs (it needs pnpm install).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    buildProgramBlackoutOverrideSection,
    buildSpliceNullSection,
    buildTimeSignalSection,
    crc32Mpeg2,
    SEGMENTATION_TYPE,
} from "../csai/scte35.mjs";

// A section with its CRC at the end has a CRC of 0 over all its bytes.
function assertValidSection(buf) {
    assert.equal(buf[0], 0xfc, "table_id");
    const sectionLength = ((buf[1] & 0x0f) << 8) | buf[2];
    assert.equal(buf.length, 3 + sectionLength, "section_length matches the real size");
    assert.equal(crc32Mpeg2(buf), 0, "CRC-32/MPEG-2 is valid");
}

test("crc32Mpeg2 matches the standard check value", () => {
    assert.equal(crc32Mpeg2(Buffer.from("123456789")), 0x0376e6e7);
});

test("time_signal sections are well formed", () => {
    const buf = buildTimeSignalSection({ segmentationEventId: 1, segmentationTypeId: SEGMENTATION_TYPE.BREAK_START, ptsTime: 900_000n });
    assertValidSection(buf);
    assert.equal(buf[13], 0x06, "splice_command_type is time_signal");
});

test("the 33-bit PTS keeps its top bit", () => {
    const pts = (1n << 32n) + 5n;
    const buf = buildTimeSignalSection({ segmentationEventId: 1, segmentationTypeId: SEGMENTATION_TYPE.BREAK_END, ptsTime: pts });
    // time_specified_flag(1) reserved(6) pts_time(33), right after splice_command_type.
    const cmd = buf.subarray(14, 19);
    const read = (BigInt(cmd[0] & 0x01) << 32n) | BigInt(cmd.readUInt32BE(1));
    assert.equal(read, pts);
});

test("splice_null and blackout sections are well formed", () => {
    assertValidSection(buildSpliceNullSection());
    assertValidSection(buildProgramBlackoutOverrideSection({ segmentationEventId: 2, ptsTime: 0n, blackedOut: true, alternateUpid: "moqt://x?ns=alt" }));
    assertValidSection(buildProgramBlackoutOverrideSection({ segmentationEventId: 2, ptsTime: 0n, blackedOut: false }));
});

test("the blackout start carries the alternate content URI, the end does not", () => {
    const start = buildProgramBlackoutOverrideSection({ segmentationEventId: 2, ptsTime: 0n, blackedOut: true, alternateUpid: "moqt://x?ns=alt" });
    const end = buildProgramBlackoutOverrideSection({ segmentationEventId: 2, ptsTime: 0n, blackedOut: false, alternateUpid: "moqt://x?ns=alt" });
    assert.ok(start.includes(Buffer.from("moqt://x?ns=alt")));
    assert.ok(!end.includes(Buffer.from("moqt://x?ns=alt")));
});
