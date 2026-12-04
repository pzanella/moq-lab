import assert from "node:assert/strict";
import { test } from "node:test";
import {
    adEnd,
    adStart,
    placementOpportunityEnd,
    placementOpportunityStart,
    programBlackoutOverride,
    SEGMENTATION_TYPE,
    SEGMENTATION_TYPE_NAMES,
} from "../sgai/event-timeline.mjs";

test("ad break records carry the media time and the SCTE-35 type", () => {
    assert.deepEqual(placementOpportunityStart(1000, 7), { m: 1000, data: { segmentation_type_id: "0x34", segmentation_event_id: 7 } });
    assert.deepEqual(placementOpportunityEnd(7000, 7).data.segmentation_type_id, "0x35");
    assert.deepEqual(adEnd(6000, 8).data, { segmentation_type_id: "0x31", segmentation_event_id: 8 });
});

test("adStart points at the ad with a URI upid (type 0x0F)", () => {
    const { data } = adStart(1000, 8, "moqt://localhost?ns=bbb-ad-0.hang");
    assert.equal(data.segmentation_type_id, "0x30");
    assert.equal(data.segmentation_upid_type, "0x0F");
    assert.equal(data.segmentation_upid_uri, "moqt://localhost?ns=bbb-ad-0.hang");
});

test("programBlackoutOverride: start has the alternate content, end restores normal delivery", () => {
    const start = programBlackoutOverride(0, 9, { blackedOut: true, alternateUpid: "moqt://x?ns=alt" }).data;
    assert.equal(start.no_regional_blackout_flag, false);
    assert.equal(start.segmentation_upid_uri, "moqt://x?ns=alt");

    const end = programBlackoutOverride(10000, 9, { blackedOut: false, alternateUpid: "moqt://x?ns=alt" }).data;
    assert.equal(end.no_regional_blackout_flag, true);
    assert.equal(end.segmentation_upid_uri, undefined);
});

test("every segmentation type has a display name", () => {
    for (const id of Object.values(SEGMENTATION_TYPE)) assert.ok(SEGMENTATION_TYPE_NAMES[id]);
});
