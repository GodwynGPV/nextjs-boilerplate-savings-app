import { pgTable, text, serial, integer, timestamp, numeric, date } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { isDateString } from "@/lib/dates";

const amountSchema = z
  .union([z.string(), z.number()])
  .refine(v => String(v).trim() !== "" && Number.isFinite(Number(v)) && Number(v) > 0, "Amount must be positive")
  .transform(String);
const dateSchema = z.string().refine(isDateString, "Invalid date");
const hasChanges = (data: object) => Object.values(data).some(v => v !== undefined);

export const accounts = pgTable("accounts", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  initialBalance: numeric("initial_balance", { precision: 12, scale: 2 }).notNull().default("0"),
  members: text("members").array().notNull().default(["Wil", "Wyn", "Bam"]),
  owner: text("owner"),
  biannualLimit: numeric("biannual_limit", { precision: 12, scale: 2 }),
  // A limit that replaces biannualLimit from a given half-year on. Earlier half-years keep the old one.
  nextBiannualLimit: numeric("next_biannual_limit", { precision: 12, scale: 2 }),
  nextBiannualLimitFrom: date("next_biannual_limit_from"),
  // A hand-entered interest estimate, used only for the year it was entered for.
  projectedInterest: numeric("projected_interest", { precision: 12, scale: 2 }),
  projectedInterestYear: integer("projected_interest_year"),
  annualInterestRate: numeric("annual_interest_rate", { precision: 6, scale: 4 }).notNull().default("0.1700"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const transactions = pgTable("transactions", {
  id: serial("id").primaryKey(),
  accountId: integer("account_id").notNull(),
  type: text("type", { enum: ["deposit", "interest", "transfer"] }).notNull(),
  // For a transfer, depositorName is who the money comes from and recipientName who gets it.
  depositorName: text("depositor_name"),
  recipientName: text("recipient_name"),
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
  date: date("date").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const accountsRelations = relations(accounts, ({ many }) => ({
  transactions: many(transactions),
}));

export const transactionsRelations = relations(transactions, ({ one }) => ({
  account: one(accounts, {
    fields: [transactions.accountId],
    references: [accounts.id],
  }),
}));

export const insertAccountSchema = createInsertSchema(accounts)
  .omit({ id: true, createdAt: true, nextBiannualLimit: true, nextBiannualLimitFrom: true, projectedInterest: true, projectedInterestYear: true })
  .extend({
    initialBalance: z.union([z.string(), z.number()]).transform(String).optional().default("0"),
    members: z.array(z.string().min(1)).optional().default(["Wil", "Wyn", "Bam"]),
    owner: z.string().nullable().optional(),
    biannualLimit: z.union([z.string(), z.number()]).transform(String).nullable().optional(),
    annualInterestRate: z.union([z.string(), z.number()]).transform(String).optional(),
  })
  .refine(a => !a.owner || a.members.includes(a.owner), { path: ["owner"], message: "Owner must be one of the members" });

export const insertTransactionSchema = createInsertSchema(transactions)
  .omit({ id: true, createdAt: true })
  .extend({
    amount: amountSchema,
    date: dateSchema,
    depositorName: z.string().nullable().optional(),
    recipientName: z.string().nullable().optional(),
  });

export const updateTransactionSchema = z.object({
  type: z.enum(["deposit", "interest", "transfer"]).optional(),
  depositorName: z.string().nullable().optional(),
  recipientName: z.string().nullable().optional(),
  amount: amountSchema.optional(),
  date: dateSchema.optional(),
}).refine(hasChanges, "Nothing to update");

export const updateAccountSchema = z.object({
  name: z.string().min(1).transform(s => s.trim()).optional(),
  owner: z.string().nullable().optional(),
  biannualLimit: z.union([z.string(), z.number()]).transform(v => v === "" ? null : String(v)).nullable().optional(),
  annualInterestRate: z.union([z.string(), z.number()]).transform(v => String(v)).optional(),
  // null goes back to the automatic estimate
  projectedInterest: amountSchema.refine(v => Number(v) < 1e10, "Amount is too large").nullable().optional(),
}).refine(hasChanges, "Nothing to update");

export type Account = typeof accounts.$inferSelect;
export type InsertAccount = z.infer<typeof insertAccountSchema>;
export type Transaction = typeof transactions.$inferSelect;
export type InsertTransaction = z.infer<typeof insertTransactionSchema>;
export type UpdateTransaction = z.infer<typeof updateTransactionSchema>;

export interface HalfYearStats {
  year: number;
  half: 1 | 2;
  deposited: number;
  limit: number | null;
}

export interface InterestShare {
  fromSavings: number;
  ownerCut: number;
  total: number;
}

export interface AccountAnalytics {
  totalBalance: number;
  totalInterest: number;
  totalContributions: number;
  ownerTax: number;
  contributors: {
    name: string;
    totalContributed: number;
    /** Received from other members minus sent to them. */
    netTransfers: number;
    /** Deposits plus transfers. Never below zero. */
    depositsOwned: number;
    /** Interest left after any of it was transferred away. */
    interestOwned: number;
    ownershipPercentage: number;
    allocatedInterest: number;
    totalValue: number;
  }[];
  growth: {
    monthOverMonth: number;
    yearOverYear: number;
    halfOverHalf: number | null;
  };
  biannual: {
    limit: number | null;
    upcoming: { limit: number | null; from: string } | null;
    current: {
      year: number;
      half: 1 | 2;
      deposited: number;
      remaining: number | null;
    };
    history: HalfYearStats[];
  };
  averageMonthlyBalance: number;
  /** Estimate of this year's payout. Interest is paid once a year. */
  projectedInterest: {
    year: number;
    amount: number;
    annualRate: number;
    /** The last payout the rate comes from, or null when the saved rate is used. */
    basedOn: { date: string; amount: number } | null;
    /** True when the amount was typed in by hand. */
    isManual: boolean;
    /** True once this year's payout is recorded, so it isn't counted twice. */
    isPaid: boolean;
    /** Who would get what if this were paid today. */
    split: ({ name: string } & InterestShare)[];
  };
  lastInterest: { date: string; amount: number } | null;
  effectiveYield: number | null;
}

export interface AccountWithAnalytics extends Account {
  analytics: AccountAnalytics;
}
