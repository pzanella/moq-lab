import assert from "node:assert/strict";
import { test } from "node:test";
import {
    behindLive,
    delayAttribute,
    fetchPath,
    maxRewind,
    pastGroup,
    rewind,
    rewindUrl,
} from "../dashboard/src/lib/dvr.js";

test("maxRewind: the --dvr window minus a margin, 0 when off", () => {
    assert.equal(maxRewind(60), 55);
    assert.equal(maxRewind(3), 0);
    assert.equal(maxRewind(0), 0);
    assert.equal(maxRewind(undefined), 0);
});

test("rewind: 10 s per step, never past the window", () => {
    assert.equal(rewind(0, 60), 10);
    assert.equal(rewind(50, 60), 55);
    assert.equal(rewind(55, 60), 55);
    assert.equal(rewind(0, 0), 0);
    assert.equal(rewind(0, 60, 5), 5);
});

test("delayAttribute: removed at the live edge, else milliseconds with the unit", () => {
    assert.equal(delayAttribute(0), null);
    assert.equal(delayAttribute(-1), null);
    assert.equal(delayAttribute(Number.NaN), null);
    assert.equal(delayAttribute(10), "10000ms");
    assert.equal(delayAttribute(2.5), "2500ms");
});

test("behindLive: newest received minus on screen, in seconds", () => {
    assert.equal(behindLive(25000, 15000), 10);
    assert.equal(behindLive(15000, 15100), 0);
    assert.equal(behindLive(undefined, 15000), null);
    assert.equal(behindLive(15000, undefined), null);
});

test("rewindUrl: a new session per rewind, the JWT kept", () => {
    assert.equal(rewindUrl("http://localhost:4443/", 0), "http://localhost:4443/");
    assert.equal(rewindUrl("http://localhost:4443/", 2), "http://localhost:4443/?rewind=2");
    assert.equal(rewindUrl("http://localhost:4443/?jwt=abc", 1), "http://localhost:4443/?jwt=abc&rewind=1");
});

test("pastGroup: groups count from 0", () => {
    assert.equal(pastGroup(12, 5), 7);
    assert.equal(pastGroup(4, 5), null);
    assert.equal(pastGroup(null, 5), null);
});

test("fetchPath: the dashboard server's forward to the relay's /fetch", () => {
    assert.equal(fetchPath("0.m4s", 7), "/api/fetch/0.m4s?group=7");
    assert.equal(fetchPath("a b", "latest"), "/api/fetch/a%20b?group=latest");
});
