import { PersonBars } from "./person-bars";
import { formatCurrency } from "@/lib/utils";
import type { AccountAnalytics } from "@/lib/db/schema";

interface Props {
  projection: AccountAnalytics["projectedInterest"];
  owner: string | null;
}

export function ProjectedSplitChart({ projection, owner }: Props) {
  const { amount, split, year } = projection;
  const rows = split.filter(m => m.total > 0);
  if (!rows.length) return null;

  const ownerCut = split.reduce((s, m) => s + m.ownerCut, 0);
  const savings = { label: "From savings", background: "var(--tone-amber)" };

  return (
    <PersonBars
      title={`Who Gets the ${year} Interest`}
      subtitle={ownerCut > 0
        ? `${owner} gets 30% (${formatCurrency(ownerCut)}) first as account owner. The other 70% (${formatCurrency(amount - ownerCut)}) is split by each person's savings today.`
        : "Split by each person's savings today."}
      series={ownerCut > 0 ? [savings, { label: "Owner's 30%", background: "var(--tone-rust)" }] : [savings]}
      rows={rows.map(m => ({
        name: m.name,
        values: [m.fromSavings, m.ownerCut],
        total: m.total,
        note: [
          `${((m.total / amount) * 100).toFixed(1)}% of the interest`,
          m.ownerCut > 0 && `${formatCurrency(m.fromSavings)} from savings + ${formatCurrency(m.ownerCut)} owner's 30%`,
        ].filter(Boolean).join(" · "),
      }))}
    />
  );
}
