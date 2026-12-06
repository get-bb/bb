import { describe, expect, it } from "vitest";
import {
  afterTry,
  believed,
  noRefusals,
  REFUSED_FOR_MS,
  REFUSALS_TO_BELIEVE,
} from "../src/refused.ts";

describe("a daemon whose token is refused", () => {
  it("does not believe one refusal, or many in a short while", () => {
    let refusals = noRefusals();
    refusals = afterTry(refusals, true, 0);
    expect(believed(refusals, 0)).toBe(false);
    for (let n = 1; n < 20; n++) refusals = afterTry(refusals, true, n * 1_000);
    expect(believed(refusals, 20_000)).toBe(false);
  });

  it("believes it once it is all the server has said for long enough", () => {
    let refusals = noRefusals();
    for (let n = 0; n < REFUSALS_TO_BELIEVE; n++)
      refusals = afterTry(refusals, true, n * 30_000);
    expect(believed(refusals, REFUSED_FOR_MS - 1)).toBe(false);
    expect(believed(refusals, REFUSED_FOR_MS)).toBe(true);
  });

  it("starts again after anything else: a connection that opened, a server that was down", () => {
    let refusals = noRefusals();
    for (let n = 0; n < REFUSALS_TO_BELIEVE; n++)
      refusals = afterTry(refusals, true, n * 30_000);
    refusals = afterTry(refusals, false, REFUSED_FOR_MS);
    expect(refusals).toEqual(noRefusals());
    refusals = afterTry(refusals, true, REFUSED_FOR_MS + 1);
    expect(believed(refusals, 2 * REFUSED_FOR_MS)).toBe(false);
  });
});
