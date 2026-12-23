import assert from "node:assert/strict";
import { test } from "node:test";
import { latest, toSeries } from "../src/history.ts";

test("candles from before the market opened are dropped", () => {
  const s = toSeries({ times: [900, 1800, 2700, 3600], prices: [1, 2, 3, 4], funding: [[1800, 0.1], [3600, 0.2]] });
  assert.deepEqual(s.prices, [2, 3, 4]);
  assert.deepEqual([...s.funding], [0.1, 0, 0.2]);
});

test("funding between candles lands on the next close, never an earlier one", () => {
  const s = toSeries({ times: [900, 1800, 2700], prices: [1, 2, 3], funding: [[900, 0.1], [1801, 0.2], [2700, 0.3]] });
  assert.equal(s.funding[1], 0);
  assert.ok(Math.abs(s.funding[2] - 0.5) < 1e-12);
});

test("latest never returns a value from the future", () => {
  const points: [number, number][] = [[10, 1], [20, 2]];
  assert.equal(latest(points, 9), null);
  assert.equal(latest(points, 19), 1);
  assert.equal(latest(points, 20), 2);
});
