import {test} from "node:test";
import assert from "node:assert/strict";
import { remainingSeconds as eta } from "../src/remaining.ts";

test("no guess until a stable sample, no ETA after completion", () => {
  assert.equal(eta(0,32,2000),null);
  assert.equal(eta(1,32,25),null);
  assert.equal(eta(32,32,33000),0);
});
test("batch estimate uses current completed work and elapsed time", () => {
  assert.equal(eta(3,10,6000),14);
  assert.equal(eta(9,10,2000),1);
});
test("HDR uses active throughput and handles paused or empty estimates", () => {
  assert.equal(eta(4,10,0,3),120);
  assert.equal(eta(0,10,0,null),null);
  assert.equal(eta(4,10,4000,0),null);
  assert.equal(eta(4,10,4000,Infinity),null);
});
