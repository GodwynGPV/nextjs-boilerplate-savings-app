import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { availableToTransfer, rowsToAnalytics } from "@/lib/db/queries";

type Row = Parameters<typeof rowsToAnalytics>[2][number];

const deposit = (depositorName: string, amount: string, date: string, id = 0): Row => ({
  id, type: "deposit", depositorName, recipientName: null, amount, date,
});
const interest = (amount: string, date: string, id = 0): Row => ({
  id, type: "interest", depositorName: null, recipientName: null, amount, date,
});

const transfer = (from: string, to: string, amount: string, date: string, id = 0): Row => ({
  id, type: "transfer", depositorName: from, recipientName: to, amount, date,
});

function interestByName(rows: Row[], owner: string | null = "A", initial = "0") {
  const { contributors } = rowsToAnalytics(initial, ["A", "B"], rows, owner);
  return Object.fromEntries(contributors.map(c => [c.name, c.allocatedInterest]));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-05-15T04:00:00Z"));
});
afterEach(() => vi.useRealTimers());

describe("interest split", () => {
  const even = [deposit("A", "100", "2026-01-01", 1), deposit("B", "100", "2026-01-01", 2)];

  it("gives the owner 30% first, then splits the rest by balance", () => {
    const split = interestByName([...even, interest("100", "2026-02-01", 3)]);
    expect(split.A).toBeCloseTo(65);
    expect(split.B).toBeCloseTo(35);
  });

  it("never allocates more than the interest earned, over many payouts", () => {
    const rows = [...even, ...[1, 2, 3, 4].map(m => interest("100", `2026-0${m}-28`, 10 + m))];
    const split = interestByName(rows, "A", "500");
    expect(split.A + split.B).toBeCloseTo(400);
  });

  it("splits purely by balance when there is no owner", () => {
    const split = interestByName([...even, interest("100", "2026-02-01", 3)], null);
    expect(split).toEqual({ A: 50, B: 50 });
  });

  it("does not depend on the order rows come back from the database", () => {
    const rows = [deposit("A", "100", "2026-01-01", 1), interest("10", "2026-02-01", 2), deposit("B", "100", "2026-02-01", 3)];
    expect(interestByName([...rows].reverse())).toEqual(interestByName(rows));
  });
});

describe("dates", () => {
  it("uses the Philippine date to pick the current half-year", () => {
    vi.setSystemTime(new Date("2026-06-30T17:00:00Z")); // 1am on Jul 1 in Manila
    const { current } = rowsToAnalytics("0", ["A"], [deposit("A", "100", "2026-07-01")]).biannual;
    expect(current).toMatchObject({ year: 2026, half: 2, deposited: 100 });
  });

  it("compares month-over-month with the end of a shorter previous month", () => {
    vi.setSystemTime(new Date("2026-03-31T04:00:00Z"));
    const rows = [deposit("A", "100", "2026-01-01"), deposit("A", "100", "2026-03-02")];
    expect(rowsToAnalytics("0", ["A"], rows).growth.monthOverMonth).toBeCloseTo(100);
  });

  it("reports the last interest date unchanged", () => {
    expect(rowsToAnalytics("0", ["A"], [interest("1", "2026-02-01")]).lastInterest?.date).toBe("2026-02-01");
  });
});

it("does not flag a half-year as over its limit because of decimal rounding", () => {
  const rows = [deposit("A", "1.10", "2026-02-01"), deposit("A", "2.20", "2026-02-02")];
  expect(rowsToAnalytics("0", ["A"], rows, null, "3.30").biannual.current).toMatchObject({ deposited: 3.3, remaining: 0 });
});

describe("transfers between members", () => {
  const rows = [deposit("A", "100", "2026-01-01", 1), deposit("B", "100", "2026-01-01", 2)];
  const moved = [...rows, transfer("B", "A", "40", "2026-02-01", 3)];
  const byName = (r: Row[]) =>
    Object.fromEntries(rowsToAnalytics("0", ["A", "B"], r).contributors.map(c => [c.name, c]));

  it("moves value from one person to the other", () => {
    expect(byName(moved).A).toMatchObject({ totalContributed: 100, netTransfers: 40, totalValue: 140, ownershipPercentage: 70 });
    expect(byName(moved).B).toMatchObject({ totalContributed: 100, netTransfers: -40, totalValue: 60, ownershipPercentage: 30 });
  });

  it("changes nothing about the account itself", () => {
    const strip = (r: Row[]) => ({ ...rowsToAnalytics("0", ["A", "B"], r, null, "500"), contributors: null });
    expect(strip(moved)).toEqual(strip(rows));
  });

  it("only affects interest paid after the transfer", () => {
    const split = byName([...rows, interest("10", "2026-01-15", 4), transfer("B", "A", "105", "2026-02-01", 5), interest("21", "2026-03-01", 6)]);
    expect(split.A.allocatedInterest).toBeCloseTo(5 + 21);
    expect(split.B.allocatedInterest).toBeCloseTo(5);
    expect(split.B.totalValue).toBeCloseTo(0);
    expect(split.B.ownershipPercentage).toBe(0);
  });

  it("limits a transfer to what the person had on that date and still has now", () => {
    const later = [...moved, deposit("B", "500", "2026-04-01", 7)];
    expect(availableToTransfer("0", ["A", "B"], later, null, "B", "2026-02-02")).toBeCloseTo(60);
    expect(availableToTransfer("0", ["A", "B"], later, null, "B", "2026-04-01")).toBeCloseTo(560);
    expect(availableToTransfer("0", ["A", "B"], moved, null, "B", "2026-01-15")).toBeCloseTo(60);
  });
});
