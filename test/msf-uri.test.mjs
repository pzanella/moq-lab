import assert from "node:assert/strict";
import { test } from "node:test";
import { buildUri, parseFragmentVars, parseUri, substitute } from "../lib/msf-uri.mjs";

test("buildUri and parseUri are the inverse of each other", () => {
    const uri = buildUri({ endpoint: "moqt://localhost:4443/", namespace: "bbb-ad-0.hang", track: "video" });
    assert.equal(uri, "moqt://localhost:4443/?ns=bbb-ad-0.hang&t=video");
    assert.deepEqual(parseUri(uri), { endpoint: "moqt://localhost:4443/", namespace: "bbb-ad-0.hang", track: "video" });
});

test("buildUri leaves the track out when it is not known", () => {
    const uri = buildUri({ endpoint: "moqt://localhost", namespace: "a b/c" });
    assert.deepEqual(parseUri(uri), { endpoint: "moqt://localhost", namespace: "a b/c", track: null });
});

test("parseFragmentVars reads key=value pairs and skips addressing parts", () => {
    assert.deepEqual(parseFragmentVars("moqt://x?ns=a#ns/name&user=u%201&geo=it"), { user: "u 1", geo: "it" });
    assert.deepEqual(parseFragmentVars("moqt://x?ns=a"), {});
});

test("substitute replaces known variables and keeps unknown ones", () => {
    assert.equal(substitute("ad-%geo%-%user%-%missing%", { geo: "it", user: "42" }), "ad-it-42-%missing%");
});
