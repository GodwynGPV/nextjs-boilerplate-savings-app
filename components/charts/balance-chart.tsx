import { PersonBars } from "./person-bars";
import { formatCurrency } from "@/lib/utils";
import type { AccountAnalytics } from "@/lib/db/schema";

const SERIES = [
  { label: "Contributions", background: "var(--tone-indigo)" },
  { label: "Interest", background: "var(--tone-amber)" },
];
// Striped, because this money hasn't been paid yet.
const PROJECTED = "repeating-linear-gradient(135deg, var(--tone-amber) 0 2px, var(--tint-amber) 2px 6px)";

export function BalanceChart({ analytics }: { analytics: AccountAnalytics }) {
  const { contributors, projectedInterest: { split, year, amount, isPaid } } = analytics;
  const showProjected = amount > 0 && !isPaid;
  const rows = contributors
    .map((c, i) => ({ ...c, projected: showProjected ? split[i].total : 0 }))
    .filter(c => c.totalValue > 0 || c.projected > 0);
  if (!rows.length) return null;

  return (
    <PersonBars
      title="Balance by Person"
      subtitle="What each person has now, after transfers."
      series={showProjected ? [...SERIES, { label: `Projected ${year} interest`, background: PROJECTED }] : SERIES}
      rows={rows.map(c => ({
        name: c.name,
        values: [c.depositsOwned, c.interestOwned, c.projected],
        total: c.totalValue,
        note: [
          `${formatCurrency(c.depositsOwned)} contributions + ${formatCurrency(c.interestOwned)} interest`,
          showProjected && `about ${formatCurrency(c.totalValue + c.projected)} after the ${year} interest`,
        ].filter(Boolean).join(" · "),
      }))}
    />
  );
}
