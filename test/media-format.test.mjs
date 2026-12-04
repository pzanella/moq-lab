import assert from "node:assert/strict";
import { test } from "node:test";
import { catalogFormat } from "../dashboard/src/lib/media-format.js";

// Shaped like the catalog.json moq-cli 0.14.20 publishes (only the fields read here).
function catalog(videoContainer, audioContainer = videoContainer) {
    return {
        video: { renditions: { "0.m4s": { codec: "avc1.42c00c", container: videoContainer } } },
        audio: { renditions: { "1.m4s": { codec: "mp4a.40.2", container: audioContainer } } },
    };
}

test("catalogFormat reads the container of `moq import fmp4` and `moq import ts`", () => {
    const cmaf = catalogFormat(catalog({ kind: "cmaf", init: "AAAA" }));
    assert.equal(cmaf.kind, "cmaf");
    assert.equal(cmaf.label, "CMAF");
    assert.match(cmaf.spec, /draft-ietf-moq-cmsf/);
    assert.equal(cmaf.playable, true);

    const legacy = catalogFormat(catalog({ kind: "legacy" }));
    assert.equal(legacy.kind, "legacy");
    assert.equal(legacy.playable, true);
});

test("catalogFormat knows LOC and treats a missing container as legacy", () => {
    assert.equal(catalogFormat(catalog({ kind: "loc" })).kind, "loc");
    assert.match(catalogFormat(catalog({ kind: "loc" })).spec, /draft-ietf-moq-loc/);
    assert.equal(catalogFormat(catalog(undefined)).kind, "legacy");
});

test("catalogFormat flags an unknown container as not playable", () => {
    const f = catalogFormat(catalog({ kind: "mkv" }));
    assert.equal(f.kind, "mkv");
    assert.equal(f.label, "mkv");
    assert.equal(f.playable, false);
});

test("catalogFormat reports renditions that disagree as mixed", () => {
    const f = catalogFormat(catalog({ kind: "cmaf", init: "AAAA" }, { kind: "legacy" }));
    assert.equal(f.kind, "mixed");
    assert.deepEqual(f.kinds, ["cmaf", "legacy"]);
    assert.equal(f.label, "CMAF + Legacy");
    assert.equal(f.playable, true);
    assert.equal(catalogFormat(catalog({ kind: "cmaf", init: "AAAA" }, { kind: "mkv" })).playable, false);
});

test("catalogFormat is null before the catalog has renditions", () => {
    assert.equal(catalogFormat(null), null);
    assert.equal(catalogFormat({}), null);
    assert.equal(catalogFormat({ video: { renditions: {} } }), null);
});
