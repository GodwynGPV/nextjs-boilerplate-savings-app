import { eq, desc } from "drizzle-orm";
import { parseDateOnly, subtractMonths, todayInManila, toISODateString } from "@/lib/dates";
import { formatCurrency } from "@/lib/utils";
import { db } from "./index";
import { accounts, transactions, type AccountAnalytics, type AccountWithAnalytics, type HalfYearStats, type InsertTransaction, type Transaction, type UpdateTransaction } from "./schema";

const OWNER_TAX_RATE = 0.30;
const DEFAULT_ANNUAL_INTEREST_RATE = 0.17;

const MS_PER_DAY = 86_400_000;
const HALF_YEAR_MONTHS = 6;

function roundToCents(amount: number): number {
  return Math.round(amount * 100) / 100;
}

function halfOf(date: Date): 1 | 2 {
  return date.getMonth() < 6 ? 1 : 2;
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function halfStart(year: number, half: 1 | 2): Date {
  return new Date(year, half === 1 ? 0 : 6, 1);
}

function halfEnd(year: number, half: 1 | 2): Date {
  // last day of June (half 1) or December (half 2)
  return new Date(year, half === 1 ? 6 : 12, 0);
}

// O(n_txns) average daily balance: walk the piecewise-constant balance curve
// segment-by-segment instead of day-by-day.
function adbOverPeriod(
  initialBalance: number,
  txns: { amount: number; date: Date }[],
  periodStart: Date,
  periodEnd: Date,
): number {
  if (periodEnd.getTime() < periodStart.getTime()) return 0;
  const totalDays = Math.floor((periodEnd.getTime() - periodStart.getTime()) / MS_PER_DAY) + 1;

  // Group by day, applying anything before the period to the opening balance.
  let balanceAtStart = initialBalance;
  const dayDeltas = new Map<number, number>();
  for (const t of txns) {
    const day = startOfDay(t.date).getTime();
    if (day < periodStart.getTime()) {
      balanceAtStart += t.amount;
    } else if (day <= periodEnd.getTime()) {
      dayDeltas.set(day, (dayDeltas.get(day) ?? 0) + t.amount);
    }
  }

  const deltaDays = Array.from(dayDeltas.entries())
    .map(([time, amount]) => ({ time, amount }))
    .sort((a, b) => a.time - b.time);

  let sum = 0;
  let balance = balanceAtStart;
  let cursor = periodStart.getTime();
  for (const { time, amount } of deltaDays) {
    const daysAtPrev = Math.floor((time - cursor) / MS_PER_DAY);
    if (daysAtPrev > 0) sum += balance * daysAtPrev;
    balance += amount;
    cursor = time;
  }
  const trailingDays = Math.floor((periodEnd.getTime() - cursor) / MS_PER_DAY) + 1;
  sum += balance * trailingDays;

  return sum / totalDays;
}

function computeAverageMonthlyBalance(
  initialBalance: number,
  txns: { amount: number; date: Date }[],
  year: number,
  half: 1 | 2,
): number {
  const periodStart = halfStart(year, half);
  const today = todayInManila();
  const monthsToCover: { start: Date; end: Date }[] = [];
  for (let i = 0; i < HALF_YEAR_MONTHS; i++) {
    const mStart = new Date(periodStart.getFullYear(), periodStart.getMonth() + i, 1);
    if (mStart.getTime() > today.getTime()) break;
    const mEnd = new Date(periodStart.getFullYear(), periodStart.getMonth() + i + 1, 0);
    const effectiveEnd = mEnd.getTime() > today.getTime() ? today : mEnd;
    monthsToCover.push({ start: mStart, end: effectiveEnd });
  }
  if (monthsToCover.length === 0) return 0;
  const monthlyAvgs = monthsToCover.map(({ start, end }) =>
    adbOverPeriod(initialBalance, txns, start, end),
  );
  return monthlyAvgs.reduce((s, v) => s + v, 0) / monthlyAvgs.length;
}

function computeBiannual(
  deposits: { amount: number; date: Date }[],
  limit: number | null,
): AccountAnalytics["biannual"] {
  const buckets = new Map<string, HalfYearStats>();
  for (const d of deposits) {
    const year = d.date.getFullYear();
    const half = halfOf(d.date);
    const key = `${year}-${half}`;
    const existing = buckets.get(key);
    if (existing) existing.deposited += d.amount;
    else buckets.set(key, { year, half, deposited: d.amount });
  }

  const now = todayInManila();
  const currentYear = now.getFullYear();
  const currentHalf = halfOf(now);
  const currentKey = `${currentYear}-${currentHalf}`;
  if (!buckets.has(currentKey)) {
    buckets.set(currentKey, { year: currentYear, half: currentHalf, deposited: 0 });
  }

  for (const bucket of buckets.values()) bucket.deposited = roundToCents(bucket.deposited);

  const history = Array.from(buckets.values()).sort((a, b) => {
    if (a.year !== b.year) return b.year - a.year;
    return b.half - a.half;
  });

  const current = buckets.get(currentKey)!;

  return {
    limit,
    current: {
      year: current.year,
      half: current.half,
      deposited: current.deposited,
      remaining: limit === null ? null : roundToCents(limit - current.deposited),
    },
    history,
  };
}

function computeAnalytics(
  initialBalance: number,
  members: string[],
  txns: { id: number; type: string; depositorName: string | null; recipientName: string | null; amount: number; date: Date }[],
  owner?: string | null,
  biannualLimit?: number | null,
  annualInterestRate: number = DEFAULT_ANNUAL_INTEREST_RATE,
): AccountAnalytics {
  // Same-day transactions count in the order they were entered.
  const sorted = [...txns].sort((a, b) => a.date.getTime() - b.date.getTime() || a.id - b.id);

  const deposits = sorted.filter(t => t.type === "deposit");
  const interests = sorted.filter(t => t.type === "interest");
  // Transfers only change who owns what, never the account balance.
  const moneyIn = sorted.filter(t => t.type !== "transfer");

  const totalContributions = deposits.reduce((s, t) => s + t.amount, 0);
  const totalInterest = interests.reduce((s, t) => s + t.amount, 0);
  const totalBalance = initialBalance + totalContributions + totalInterest;

  const interestAllocated: Record<string, number> = Object.fromEntries(members.map(m => [m, 0]));
  const contributed: Record<string, number> = Object.fromEntries(members.map(m => [m, 0]));
  const netTransfers: Record<string, number> = Object.fromEntries(members.map(m => [m, 0]));
  let runningInterest = 0;
  let ownerTax = 0;

  const activeOwner = owner && members.includes(owner) ? owner : null;

  for (const t of sorted) {
    if (t.type === "deposit" && t.depositorName) {
      contributed[t.depositorName] = (contributed[t.depositorName] ?? 0) + t.amount;
    } else if (t.type === "transfer" && t.depositorName && t.recipientName) {
      netTransfers[t.depositorName] = (netTransfers[t.depositorName] ?? 0) - t.amount;
      netTransfers[t.recipientName] = (netTransfers[t.recipientName] ?? 0) + t.amount;
    } else if (t.type === "interest") {
      // Shares come from balances before this payout. Adding the owner's cut first
      // would count it twice and hand out more than was earned.
      const balances = members.map(
        name =>
          initialBalance / members.length +
          (contributed[name] ?? 0) + (netTransfers[name] ?? 0) + (interestAllocated[name] ?? 0),
      );
      let distributable = t.amount;

      // 30% account owner tax goes to the owner first
      if (activeOwner) {
        const tax = t.amount * OWNER_TAX_RATE;
        interestAllocated[activeOwner] = (interestAllocated[activeOwner] ?? 0) + tax;
        ownerTax += tax;
        distributable = t.amount - tax;
      }

      const snapshotTotal =
        initialBalance +
        Object.values(contributed).reduce((s, v) => s + v, 0) +
        runningInterest;

      if (snapshotTotal > 0) {
        members.forEach((name, i) => {
          interestAllocated[name] = (interestAllocated[name] ?? 0) + distributable * (balances[i] / snapshotTotal);
        });
      }
      runningInterest += t.amount;
    }
  }

  // Someone who also gave away interest can go below zero here, so stop at 0%.
  const ownedDeposits = (name: string) =>
    Math.max(0, roundToCents((contributed[name] ?? 0) + (netTransfers[name] ?? 0)));
  const totalOwned = Object.keys(contributed).reduce((s, name) => s + ownedDeposits(name), 0);

  const contributors = members.map(name => {
    const totalContributed = contributed[name] ?? 0;
    const allocatedInterest = interestAllocated[name] ?? 0;
    return {
      name,
      totalContributed,
      netTransfers: netTransfers[name] ?? 0,
      ownershipPercentage: totalOwned > 0 ? (ownedDeposits(name) / totalOwned) * 100 : 0,
      allocatedInterest,
      totalValue: totalContributed + (netTransfers[name] ?? 0) + allocatedInterest,
    };
  });

  const now = todayInManila();
  const oneMonthAgo = subtractMonths(now, 1);
  const oneYearAgo = subtractMonths(now, 12);

  function balanceAtDate(date: Date): number {
    const before = moneyIn.filter(t => t.date <= date);
    return initialBalance + before.reduce((s, t) => s + t.amount, 0);
  }

  const balMonth = balanceAtDate(oneMonthAgo);
  const balYear = balanceAtDate(oneYearAgo);

  const biannual = computeBiannual(deposits, biannualLimit ?? null);
  const sortedAmountDate = moneyIn.map(t => ({ amount: t.amount, date: t.date }));
  const averageMonthlyBalance = computeAverageMonthlyBalance(
    initialBalance,
    sortedAmountDate,
    biannual.current.year,
    biannual.current.half,
  );

  // Half-over-Half: balance at end of previous half vs current balance
  const currHalfStart = halfStart(biannual.current.year, biannual.current.half);
  const prevHalfEnd = new Date(currHalfStart.getTime() - MS_PER_DAY);
  const balPrevHalf = balanceAtDate(prevHalfEnd);
  const halfOverHalf = balPrevHalf > 0
    ? ((totalBalance - balPrevHalf) / balPrevHalf) * 100
    : moneyIn.length > 0 && moneyIn[0].date.getTime() < currHalfStart.getTime() ? 0 : null;

  // Last interest
  const lastInterestTxn = interests.length > 0 ? interests[interests.length - 1] : null;
  const lastInterest = lastInterestTxn
    ? { date: toISODateString(lastInterestTxn.date), amount: lastInterestTxn.amount }
    : null;

  // Effective yield = annualized return based on all-time ADB
  let effectiveYield: number | null = null;
  if (moneyIn.length > 0 && totalInterest > 0) {
    const firstDate = startOfDay(moneyIn[0].date);
    const today = todayInManila();
    const days = Math.floor((today.getTime() - firstDate.getTime()) / MS_PER_DAY) + 1;
    if (days >= 30) {
      const allTimeADB = adbOverPeriod(initialBalance, sortedAmountDate, firstDate, today);
      if (allTimeADB > 0) {
        effectiveYield = (totalInterest / allTimeADB) * (365 / days) * 100;
      }
    }
  }

  // Projected interest for the current half-year at the annual rate.
  // halfYearTarget = avgMonthlyBalance * (rate / 2)
  const halfYearTarget = averageMonthlyBalance * (annualInterestRate / 2);
  const currHalfEndDate = halfEnd(biannual.current.year, biannual.current.half);
  const earnedThisHalf = interests
    .filter(t => t.date >= currHalfStart && t.date <= currHalfEndDate)
    .reduce((s, t) => s + t.amount, 0);
  const variance = earnedThisHalf - halfYearTarget;
  const projectedInterest = {
    annualRate: annualInterestRate,
    halfYearTarget,
    earnedThisHalf,
    remaining: Math.max(0, halfYearTarget - earnedThisHalf),
    variance,
    variancePct: halfYearTarget > 0 ? (variance / halfYearTarget) * 100 : null,
  };

  return {
    totalBalance,
    totalInterest,
    totalContributions,
    ownerTax,
    contributors,
    growth: {
      monthOverMonth: balMonth > 0 ? ((totalBalance - balMonth) / balMonth) * 100 : 0,
      yearOverYear: balYear > 0 ? ((totalBalance - balYear) / balYear) * 100 : 0,
      halfOverHalf,
    },
    biannual,
    averageMonthlyBalance,
    projectedInterest,
    lastInterest,
    effectiveYield,
  };
}

type TransactionRow = Pick<Transaction, "id" | "type" | "depositorName" | "recipientName" | "amount" | "date">;

export function rowsToAnalytics(
  initialBalance: string,
  members: string[],
  rows: TransactionRow[],
  owner?: string | null,
  biannualLimit?: string | null,
  annualInterestRate?: string | null,
): AccountAnalytics {
  const txns = rows.map(r => ({
    id: r.id,
    type: r.type,
    depositorName: r.depositorName,
    recipientName: r.recipientName,
    amount: parseFloat(r.amount),
    date: parseDateOnly(r.date),
  }));
  const limit = biannualLimit == null ? null : parseFloat(biannualLimit);
  const rate = annualInterestRate == null ? DEFAULT_ANNUAL_INTEREST_RATE : parseFloat(annualInterestRate);
  return computeAnalytics(parseFloat(initialBalance), members, txns, owner, limit, rate);
}

/** What a member can give away: the lower of their share on that date and their share now. */
export function availableToTransfer(
  initialBalance: string,
  members: string[],
  rows: TransactionRow[],
  owner: string | null,
  name: string,
  date: string,
): number {
  const shareOf = (txns: TransactionRow[]) =>
    rowsToAnalytics(initialBalance, members, txns, owner).contributors.find(c => c.name === name)?.totalValue ?? 0;
  // Round down, so nobody can send a fraction of a cent they don't have.
  const share = Math.min(shareOf(rows.filter(r => r.date <= date)), shareOf(rows));
  return Math.max(0, Math.floor(roundToCents(share * 100)) / 100);
}

/** Returns why a transfer can't be saved, or null if it is fine. */
export async function transferError(
  accountId: number,
  transfer: { depositorName?: string | null; recipientName?: string | null; amount: string; date: string },
  editingId?: number,
): Promise<string | null> {
  const account = await db.query.accounts.findFirst({ where: eq(accounts.id, accountId), with: { transactions: true } });
  if (!account) return "Account not found";
  const { depositorName: from, recipientName: to, amount, date } = transfer;
  if (!from || !to || from === to || !account.members.includes(from) || !account.members.includes(to)) {
    return "Pick two different members of this account.";
  }
  const others = account.transactions.filter(t => t.id !== editingId);
  const available = availableToTransfer(account.initialBalance, account.members, others, account.owner, from, date);
  return Number(amount) > available ? `${from} only has ${formatCurrency(available)} to transfer.` : null;
}

export async function getAllAccounts(): Promise<AccountWithAnalytics[]> {
  const rows = await db.query.accounts.findMany({
    with: { transactions: true },
    orderBy: [desc(accounts.createdAt)],
  });

  return rows.map(acc => ({
    ...acc,
    analytics: rowsToAnalytics(acc.initialBalance, acc.members, acc.transactions, acc.owner, acc.biannualLimit, acc.annualInterestRate),
  }));
}

export async function getAccount(id: number): Promise<AccountWithAnalytics | null> {
  const acc = await db.query.accounts.findFirst({
    where: eq(accounts.id, id),
    with: { transactions: { orderBy: [desc(transactions.date), desc(transactions.createdAt)] } },
  });
  if (!acc) return null;
  return { ...acc, analytics: rowsToAnalytics(acc.initialBalance, acc.members, acc.transactions, acc.owner, acc.biannualLimit, acc.annualInterestRate) };
}

export async function createAccount(data: { name: string; initialBalance?: string; members?: string[]; owner?: string | null; biannualLimit?: string | null; annualInterestRate?: string }) {
  const [acc] = await db
    .insert(accounts)
    .values({
      name: data.name,
      initialBalance: data.initialBalance ?? "0",
      members: data.members ?? ["Wil", "Wyn", "Bam"],
      owner: data.owner ?? null,
      biannualLimit: data.biannualLimit ?? null,
      ...(data.annualInterestRate !== undefined ? { annualInterestRate: data.annualInterestRate } : {}),
    })
    .returning();
  return acc;
}

export async function updateAccount(id: number, data: { name?: string; owner?: string | null; biannualLimit?: string | null; annualInterestRate?: string }) {
  const [acc] = await db.update(accounts).set(data).where(eq(accounts.id, id)).returning();
  return acc;
}

export async function deleteAccount(id: number) {
  // All or nothing, so a failure can't wipe the history but keep the account.
  await db.transaction(async tx => {
    await tx.delete(transactions).where(eq(transactions.accountId, id));
    await tx.delete(accounts).where(eq(accounts.id, id));
  });
}

export async function accountExists(id: number): Promise<boolean> {
  const rows = await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, id));
  return rows.length > 0;
}

export async function getTransactions(accountId: number) {
  return db.query.transactions.findMany({
    where: eq(transactions.accountId, accountId),
    orderBy: [desc(transactions.date), desc(transactions.createdAt)],
  });
}

export async function getTransaction(id: number) {
  return db.query.transactions.findFirst({ where: eq(transactions.id, id) });
}

export async function createTransaction(data: InsertTransaction) {
  const [txn] = await db.insert(transactions).values(data).returning();
  return txn;
}

export async function updateTransaction(id: number, data: UpdateTransaction) {
  const [txn] = await db.update(transactions).set(data).where(eq(transactions.id, id)).returning();
  return txn;
}

export async function deleteTransaction(id: number) {
  await db.delete(transactions).where(eq(transactions.id, id));
}

export async function getAllTransactions() {
  return db.query.transactions.findMany({
    with: { account: true },
    orderBy: [desc(transactions.date), desc(transactions.createdAt)],
  });
}
