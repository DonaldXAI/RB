import { applyCherryTestEnv } from "./cherryTestEnv.js";

applyCherryTestEnv();

const { publicPricedCurrentMc } = await import("../lib/callerPublicApi.js");

import assert from "node:assert/strict";
import test from "node:test";

test("hides dust current MC on priced calls", () => {
  assert.equal(publicPricedCurrentMc(29_219, 0.38, true), null);
  assert.equal(publicPricedCurrentMc(223_191, 0.28, true), null);
  assert.equal(publicPricedCurrentMc(468_472, 2.23, true), null);
});

test("keeps a live collapsed current MC", () => {
  assert.equal(publicPricedCurrentMc(142_318, 4_995, true), 4_995);
});

test("hides a dead-pool rug print that is still above the collapse line", () => {
  assert.equal(publicPricedCurrentMc(186_656, 281_292, true), null);
});

test("shows current MC when the call is not rugged", () => {
  assert.equal(publicPricedCurrentMc(44_436, 1_154, false), 1_154);
});
