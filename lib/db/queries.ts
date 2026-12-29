import { eq, desc } from "drizzle-orm";
import { parseDateOnly, subtractMonths, todayInManila, toISODateString } from "@/lib/dates";
import { formatCurrency } from "@/lib/utils";
import { db } from "./index";
import { accounts, transactions, type Account, type AccountAnalytics, type AccountWithAnalytics, type HalfYearStats, type InsertTransaction, type InterestShare, type Transaction, type UpdateTransaction } from "./schema";

const OWNER_TAX_RATE = 0.30;
const DEFAULT_ANNUAL_INTEREST_RATE = 0.17;

const MS_PER_DAY = 86_400_000;
// Payouts this close together are one payout entered in parts.
const SAME_PAYOUT_DAYS = 30;
// A shorter stretch says too little about a yearly rate.
const MIN_RATE_DAYS = 90;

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
): number {
  const today = todayInManila();
  const monthsToCover: { start: Date; end: Date }[] = [];
  for (let i = 0; i < 12; i++) {
    const mStart = new Date(year, i, 1);
    if (mStart.getTime() > today.getTime()) break;
    const mEnd = new Date(year, i + 1, 0);
    const effectiveEnd = mEnd.getTime() > today.getTime() ? today : mEnd;
    monthsToCover.push({ start: mStart, end: effectiveEnd });
  }
  if (monthsToCover.length === 0) return 0;
  const monthlyAvgs = monthsToCover.map(({ start, end }) =>
    adbOverPeriod(initialBalance, txns, start, end),
  );
  return monthlyAvgs.reduce((s, v) => s + v, 0) / monthlyAvgs.length;
}

// The yearly rate the last payout gave: interest over the average balance since the payout before it.
function lastPayoutRate(
  initialBalance: number,
  moneyIn: { type: string; amount: number; date: Date }[],
): { annualRate: number; date: string; amount: number } | null {
  const payouts: { start: Date; date: Date; amount: number }[] = [];
  for (const t of moneyIn) {
    if (t.type !== "interest") continue;
    const last = payouts.at(-1);
    if (last && t.date.getTime() - last.date.getTime() <= SAME_PAYOUT_DAYS * MS_PER_DAY) {
      last.date = t.date;
      last.amount += t.amount;
    } else {
      payouts.push({ start: t.date, date: t.date, amount: t.amount });
    }
  }
  const last = payouts.at(-1);
  if (!last) return null;

  const previous = payouts.at(-2);
  // Without an earlier payout, count from the first deposit, unless an opening balance was there before it.
  if (!previous && initialBalance > 0) return null;
  const from = previous?.date ?? moneyIn[0].date;
  const to = new Date(last.start.getFullYear(), last.start.getMonth(), last.start.getDate() - 1);
  const days = Math.round((to.getTime() - from.getTime()) / MS_PER_DAY) + 1;
  const averageBalance = adbOverPeriod(initialBalance, moneyIn, from, to);
  if (days < MIN_RATE_DAYS || averageBalance <= 0) return null;
  return {
    annualRate: (last.amount / averageBalance) * (365 / days),
    date: toISODateString(last.date),
    amount: roundToCents(last.amount),
  };
}

// The owner's 30% comes off the top, then the rest is split by balance.
// Balances are from before the payout: adding the owner's cut first would count it twice.
function splitInterest(amount: number, balances: number[], total: number, ownerIndex: number): InterestShare[] {
  const ownerTax = ownerIndex >= 0 ? amount * OWNER_TAX_RATE : 0;
  return balances.map((balance, i) => {
    const ownerCut = i === ownerIndex ? ownerTax : 0;
    const fromSavings = total > 0 ? (amount - ownerTax) * (balance / total) : 0;
    return { fromSavings, ownerCut, total: fromSavings + ownerCut };
  });
}

type ScheduledLimit = { limit: number | null; from: string };

function computeBiannual(
  deposits: { amount: number; date: Date }[],
  baseLimit: number | null,
  scheduled: ScheduledLimit | null,
): AccountAnalytics["biannual"] {
  const limitFor = (year: number, half: 1 | 2) =>
    scheduled && toISODateString(halfStart(year, half)) >= scheduled.from ? scheduled.limit : baseLimit;
  const buckets = new Map<string, HalfYearStats>();
  for (const d of deposits) {
    const year = d.date.getFullYear();
    const half = halfOf(d.date);
    const key = `${year}-${half}`;
    const existing = buckets.get(key);
    if (existing) existing.deposited += d.amount;
    else buckets.set(key, { year, half, deposited: d.amount, limit: limitFor(year, half) });
  }

  const now = todayInManila();
  const currentYear = now.getFullYear();
  const currentHalf = halfOf(now);
  const currentKey = `${currentYear}-${currentHalf}`;
  if (!buckets.has(currentKey)) {
    buckets.set(currentKey, { year: currentYear, half: currentHalf, deposited: 0, limit: limitFor(currentYear, currentHalf) });
  }

  for (const bucket of buckets.values()) bucket.deposited = roundToCents(bucket.deposited);

  const history = Array.from(buckets.values()).sort((a, b) => {
    if (a.year !== b.year) return b.year - a.year;
    return b.half - a.half;
  });

  const current = buckets.get(currentKey)!;
  const { limit } = current;

  return {
    limit,
    upcoming: scheduled && toISODateString(halfStart(currentYear, currentHalf)) < scheduled.from ? scheduled : null,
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
  scheduledLimit: ScheduledLimit | null = null,
  annualInterestRate: number = DEFAULT_ANNUAL_INTEREST_RATE,
  manualProjection: { amount: number; year: number } | null = null,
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

  const ownerIndex = owner ? members.indexOf(owner) : -1;

  for (const t of sorted) {
    if (t.type === "deposit" && t.depositorName) {
      contributed[t.depositorName] = (contributed[t.depositorName] ?? 0) + t.amount;
    } else if (t.type === "transfer" && t.depositorName && t.recipientName) {
      netTransfers[t.depositorName] = (netTransfers[t.depositorName] ?? 0) - t.amount;
      netTransfers[t.recipientName] = (netTransfers[t.recipientName] ?? 0) + t.amount;
    } else if (t.type === "interest") {
      const balances = members.map(
        name =>
          initialBalance / members.length +
          (contributed[name] ?? 0) + (netTransfers[name] ?? 0) + (interestAllocated[name] ?? 0),
      );
      const totalBefore =
        initialBalance +
        Object.values(contributed).reduce((sum, v) => sum + v, 0) +
        runningInterest;
      splitInterest(t.amount, balances, totalBefore, ownerIndex).forEach((share, i) => {
        interestAllocated[members[i]] += share.total;
        ownerTax += share.ownerCut;
      });
      runningInterest += t.amount;
    }
  }

  const valueOf = (name: string) =>
    (contributed[name] ?? 0) + (netTransfers[name] ?? 0) + (interestAllocated[name] ?? 0);
  const totalValueOwned = members.reduce((s, name) => s + valueOf(name), 0);

  const contributors = members.map(name => {
    const totalContributed = contributed[name] ?? 0;
    const allocatedInterest = interestAllocated[name] ?? 0;
    const totalValue = valueOf(name);
    const depositsOwned = Math.max(0, roundToCents(totalContributed + (netTransfers[name] ?? 0)));
    return {
      name,
      totalContributed,
      netTransfers: netTransfers[name] ?? 0,
      depositsOwned,
      interestOwned: totalValue - depositsOwned,
      ownershipPercentage: totalValueOwned > 0 ? (Math.max(0, totalValue) / totalValueOwned) * 100 : 0,
      allocatedInterest,
      totalValue,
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

  const biannual = computeBiannual(deposits, biannualLimit ?? null, scheduledLimit);
  const sortedAmountDate = moneyIn.map(t => ({ amount: t.amount, date: t.date }));
  const averageMonthlyBalance = computeAverageMonthlyBalance(
    initialBalance,
    sortedAmountDate,
    now.getFullYear(),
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

  // Projected interest: this year's average balance at the rate the last payout gave.
  const lastRate = lastPayoutRate(initialBalance, moneyIn);
  const automaticRate = lastRate?.annualRate ?? annualInterestRate;
  // A payout in January to June is for the year before, so only a later one settles this year.
  const isPaid = interests.some(t => t.date.getFullYear() === now.getFullYear() && halfOf(t.date) === 2);
  const isManual = manualProjection?.year === now.getFullYear();
  const projectedAmount = isManual ? manualProjection!.amount : averageMonthlyBalance * automaticRate;
  const projectedSplit = splitInterest(
    projectedAmount,
    members.map(name => initialBalance / members.length + valueOf(name)),
    totalBalance,
    ownerIndex,
  );
  const projectedInterest = {
    year: now.getFullYear(),
    amount: projectedAmount,
    annualRate: isManual ? (averageMonthlyBalance > 0 ? projectedAmount / averageMonthlyBalance : 0) : automaticRate,
    basedOn: lastRate && { date: lastRate.date, amount: lastRate.amount },
    isManual,
    isPaid,
    split: members.map((name, i) => ({ name, ...projectedSplit[i] })),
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
  scheduledLimit?: { limit: string | null; from: string | null },
  manualProjection?: { amount: string | null; year: number | null },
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
  // A null limit here means "no limit from this date", not "keep the old one".
  const scheduled = scheduledLimit?.from
    ? { limit: scheduledLimit.limit == null ? null : parseFloat(scheduledLimit.limit), from: scheduledLimit.from }
    : null;
  const manual = manualProjection?.amount != null && manualProjection.year != null
    ? { amount: parseFloat(manualProjection.amount), year: manualProjection.year }
    : null;
  const rate = annualInterestRate == null ? DEFAULT_ANNUAL_INTEREST_RATE : parseFloat(annualInterestRate);
  return computeAnalytics(parseFloat(initialBalance), members, txns, owner, limit, scheduled, rate, manual);
}

function accountAnalytics(acc: Account & { transactions: Transaction[] }): AccountAnalytics {
  return rowsToAnalytics(
    acc.initialBalance, acc.members, acc.transactions, acc.owner, acc.biannualLimit, acc.annualInterestRate,
    { limit: acc.nextBiannualLimit, from: acc.nextBiannualLimitFrom },
    { amount: acc.projectedInterest, year: acc.projectedInterestYear },
  );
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
    analytics: accountAnalytics(acc),
  }));
}

export async function getAccount(id: number): Promise<AccountWithAnalytics | null> {
  const acc = await db.query.accounts.findFirst({
    where: eq(accounts.id, id),
    with: { transactions: { orderBy: [desc(transactions.date), desc(transactions.createdAt)] } },
  });
  if (!acc) return null;
  return { ...acc, analytics: accountAnalytics(acc) };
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

export async function updateAccount(id: number, data: { name?: string; owner?: string | null; biannualLimit?: string | null; annualInterestRate?: string; projectedInterest?: string | null }) {
  const { biannualLimit, ...rest } = data;
  const projectionYear = data.projectedInterest === undefined
    ? {}
    : { projectedInterestYear: data.projectedInterest === null ? null : todayInManila().getFullYear() };
  let limitChange = {};
  if (biannualLimit !== undefined) {
    const existing = await db.query.accounts.findFirst({ where: eq(accounts.id, id) });
    // Once a scheduled limit has started, edits change that one, so older half-years keep theirs.
    const started = existing?.nextBiannualLimitFrom && existing.nextBiannualLimitFrom <= toISODateString(todayInManila());
    limitChange = started ? { nextBiannualLimit: biannualLimit } : { biannualLimit };
  }
  const [acc] = await db.update(accounts).set({ ...rest, ...projectionYear, ...limitChange }).where(eq(accounts.id, id)).returning();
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
