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
    // Everything except the per-person figures, which are meant to change.
    const strip = (r: Row[]) => {
      const all = rowsToAnalytics("0", ["A", "B"], r, null, "500");
      return { ...all, contributors: null, projectedInterest: { ...all.projectedInterest, split: null } };
    };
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

describe("projected interest", () => {
  const project = (rows: Row[], initial = "0") => rowsToAnalytics(initial, ["A", "B"], rows).projectedInterest;

  it("applies the last payout's yearly rate to this year's average balance", () => {
    // 1000 for the half-year to Dec 31 on a 20,000 balance is about 10% a year.
    const rows = [deposit("A", "20000", "2025-07-01", 1), interest("1000", "2025-12-31", 2)];
    const p = project(rows);
    expect(p.annualRate).toBeCloseTo((1000 / 20000) * (365 / 183), 6);
    expect(p.amount).toBeCloseTo(21000 * p.annualRate, 2);
    expect(p).toMatchObject({ year: 2026, basedOn: { date: "2025-12-31", amount: 1000 } });
  });

  it("measures from the payout before it", () => {
    const rows = [
      deposit("A", "10000", "2024-01-01", 1), interest("500", "2024-12-31", 2), interest("2100", "2025-12-31", 3),
    ];
    expect(project(rows).annualRate).toBeCloseTo(0.2, 6);
  });

  it("treats payouts entered a few days apart as one", () => {
    const rows = [
      deposit("A", "10000", "2025-01-01", 1), interest("600", "2025-12-28", 2), interest("400", "2025-12-31", 3),
    ];
    expect(project(rows)).toMatchObject({ basedOn: { date: "2025-12-31", amount: 1000 } });
    expect(project(rows).annualRate).toBeCloseTo(0.1, 2);
  });

  it("falls back to the saved rate when there is no usable payout", () => {
    expect(project([deposit("A", "1000", "2025-01-01")])).toMatchObject({ annualRate: 0.17, basedOn: null });
    // The start of an opening balance is unknown, so one payout can't give a rate.
    expect(project([deposit("A", "1", "2025-08-01", 1), interest("50", "2025-12-31", 2)], "1000").basedOn).toBeNull();
  });
});

describe("scheduled half-year limit", () => {
  const rows = [deposit("A", "30000", "2026-12-01", 1), deposit("A", "10000", "2027-01-05", 2)];
  const biannual = () =>
    rowsToAnalytics("0", ["A"], rows, null, "50000", null, { limit: "25000", from: "2027-01-01" }).biannual;

  it("keeps the old limit until it starts, and announces the new one", () => {
    vi.setSystemTime(new Date("2026-12-29T04:00:00Z"));
    expect(biannual()).toMatchObject({ limit: 50000, upcoming: { limit: 25000, from: "2027-01-01" } });
  });

  it("applies from its start without changing earlier half-years", () => {
    vi.setSystemTime(new Date("2026-12-31T17:00:00Z")); // Jan 1 in Manila
    const b = biannual();
    expect(b).toMatchObject({ limit: 25000, upcoming: null, current: { remaining: 15000 } });
    expect(b.history.map(h => [h.year, h.half, h.limit])).toEqual([[2027, 1, 25000], [2026, 2, 50000]]);
  });

  it("can be cleared without bringing the old limit back", () => {
    vi.setSystemTime(new Date("2027-02-01T04:00:00Z"));
    const b = rowsToAnalytics("0", ["A"], rows, null, "50000", null, { limit: null, from: "2027-01-01" }).biannual;
    expect(b.limit).toBeNull();
    expect(b.history.map(h => h.limit)).toEqual([null, 50000]);
  });
});

it("shows each person's deposits after transfers, so chart and ownership line up", () => {
  const rows = [
    deposit("A", "300", "2026-01-01", 1), deposit("B", "100", "2026-01-01", 2),
    interest("40", "2026-02-01", 3), transfer("B", "A", "100", "2026-03-01", 4),
  ];
  const [a, b] = rowsToAnalytics("0", ["A", "B"], rows).contributors;
  expect(a).toMatchObject({ depositsOwned: 400, interestOwned: 30, totalValue: 430 });
  expect(b).toMatchObject({ depositsOwned: 0, interestOwned: 10, totalValue: 10 });
  expect(b.ownershipPercentage).toBeCloseTo((10 / 440) * 100);
  // Giving away interest too comes out of the interest bar, never below zero.
  const [, drained] = rowsToAnalytics("0", ["A", "B"], [...rows, transfer("B", "A", "4", "2026-03-02", 5)]).contributors;
  expect(drained).toMatchObject({ depositsOwned: 0, interestOwned: 6, totalValue: 6 });
});

describe("projected interest split and manual amount", () => {
  const rows = [deposit("A", "300", "2026-01-01", 1), deposit("B", "100", "2026-01-01", 2)];
  const project = (owner: string | null, manual?: { amount: string | null; year: number | null }) =>
    rowsToAnalytics("0", ["A", "B"], rows, owner, null, "0.1", undefined, manual).projectedInterest;

  it("splits the estimate the way a real payout would be", () => {
    const p = project("B", { amount: "100", year: 2026 });
    expect(p.split).toEqual([
      { name: "A", fromSavings: 52.5, ownerCut: 0, total: 52.5 },
      { name: "B", fromSavings: 17.5, ownerCut: 30, total: 47.5 },
    ]);
    const paid = rowsToAnalytics("0", ["A", "B"], [...rows, interest("100", "2026-05-15", 3)], "B").contributors;
    expect(paid.map(c => c.allocatedInterest)).toEqual(p.split.map(s => s.total));
  });

  it("has no owner cut without an owner, and adds up to the estimate", () => {
    const p = project(null);
    expect(p.split.every(s => s.ownerCut === 0)).toBe(true);
    expect(p.split.reduce((s, m) => s + m.total, 0)).toBeCloseTo(p.amount);
  });

  it("counts this year as paid only once a July to December payout is recorded", () => {
    vi.setSystemTime(new Date("2026-12-31T04:00:00Z"));
    const paid = (date: string) => rowsToAnalytics("0", ["A", "B"], [...rows, interest("10", date, 3)]).projectedInterest.isPaid;
    expect(paid("2026-01-10")).toBe(false);
    expect(paid("2026-12-31")).toBe(true);
  });

  it("uses a manual amount only for the year it was entered", () => {
    expect(project(null, { amount: "100", year: 2026 })).toMatchObject({ amount: 100, isManual: true, annualRate: 0.25 });
    expect(project(null, { amount: "100", year: 2025 })).toMatchObject({ isManual: false, annualRate: 0.1 });
    expect(project(null, { amount: null, year: null }).amount).toBeCloseTo(40);
  });
});
