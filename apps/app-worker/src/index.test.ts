import { describe, expect, it } from "vitest";
import { paged, pageParams } from "./http.js";

describe("API paging", () => {
  it("clamps invalid values to defaults", () => {
    expect(pageParams(new URL("https://example.test/?page=-1&limit=500"))).toEqual({
      page: 1,
      limit: 50,
      offset: 0,
    });
  });
  it("reports total pages", () => {
    expect(paged([1, 2], 2, 2, 5)).toMatchObject({ page: 2, totalPages: 3 });
  });
});
