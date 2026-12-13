import { expect, it } from "vitest";
import { atATime } from "./at-a-time";

it("atATime keeps at most n in flight, uses all n, and returns results in item order", async () => {
  let inFlight = 0;
  let most = 0;
  const items = Array.from({ length: 20 }, (_, i) => i);
  const results = await atATime(3, items, async (x, i) => {
    most = Math.max(most, ++inFlight);
    await new Promise((r) => setTimeout(r, (x * 7) % 5));
    inFlight--;
    return `${x}:${i}`;
  });
  expect(most).toBe(3);
  expect(results).toEqual(items.map((x) => `${x}:${x}`));
});
