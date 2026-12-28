import { expect, it } from "vitest";
import { formatDate, toISODateString } from "@/lib/utils";
import { parseId } from "@/lib/parse-id";
import { safeRedirectPath } from "@/lib/safe-redirect";

it("uses the local calendar day, not the UTC one", () => {
  expect(toISODateString(new Date(2026, 4, 15, 0, 30))).toBe("2026-05-15");
  expect(toISODateString(new Date(2026, 4, 15, 23, 30))).toBe("2026-05-15");
});

it("shows a stored date as that same day", () => {
  expect(formatDate("2026-05-15")).toContain("15");
});

it("only redirects to paths on this site after login", () => {
  expect(safeRedirectPath("/accounts/1")).toBe("/accounts/1");
  for (const bad of [null, "", "https://evil.example", "//evil.example", "/\\evil.example", "/\t/evil.example", "javascript:alert(1)"]) {
    expect(safeRedirectPath(bad)).toBe("/");
  }
});

it("accepts only valid ids", () => {
  expect(parseId("12")).toBe(12);
  for (const bad of ["abc", "1abc", "0", "-1", "1.5", "99999999999"]) expect(parseId(bad)).toBeNull();
});
