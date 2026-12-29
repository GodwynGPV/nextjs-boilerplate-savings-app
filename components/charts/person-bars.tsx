import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatCurrency } from "@/lib/utils";

export interface BarSeries {
  label: string;
  /** Any CSS background. */
  background: string;
}

interface Props {
  title: string;
  subtitle: string;
  series: BarSeries[];
  /** One value per series, in the same order. */
  rows: { name: string; values: number[]; total: number; note: string }[];
}

/** One stacked bar per person, on a shared scale, with every amount written out. */
export function PersonBars({ title, subtitle, series, rows }: Props) {
  const longest = Math.max(...rows.map(r => r.values.reduce((s, v) => s + v, 0)));

  return (
    <Card className="border-border/60">
      <CardHeader className="pb-2">
        <CardTitle className="font-display text-lg font-medium tracking-tight">{title}</CardTitle>
        <p className="text-xs text-muted-foreground">{subtitle}</p>
      </CardHeader>
      <CardContent className="space-y-5">
        {series.length > 1 && (
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {series.map(s => (
              <li key={s.label} className="flex items-center gap-1.5">
                <span aria-hidden className="h-2.5 w-2.5 rounded-sm" style={{ background: s.background }} />
                {s.label}
              </li>
            ))}
          </ul>
        )}
        <ul className="space-y-5">
          {rows.map(row => (
            <li key={row.name}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-sm font-medium">{row.name}</span>
                <span className="font-display text-lg font-medium tabular-nums">{formatCurrency(row.total)}</span>
              </div>
              <div aria-hidden className="mt-1.5 flex h-4 gap-0.5">
                {row.values.map((value, i) => value > 0 && (
                  <div
                    key={series[i].label}
                    title={`${series[i].label}: ${formatCurrency(value)}`}
                    className="min-w-0.5 last:rounded-r"
                    style={{ width: `${(value / longest) * 100}%`, background: series[i].background }}
                  />
                ))}
              </div>
              <p className="mt-1.5 text-xs text-muted-foreground tabular-nums">{row.note}</p>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
