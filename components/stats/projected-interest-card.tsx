"use client";

import { useState } from "react";
import { Pencil, Check, X, Info } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useUpdateAccount } from "@/hooks/use-accounts";
import { formatCurrency, formatDate } from "@/lib/utils";
import type { AccountAnalytics } from "@/lib/db/schema";

interface Props {
  accountId: number;
  projection: AccountAnalytics["projectedInterest"];
}

export function ProjectedInterestCard({ accountId, projection }: Props) {
  const { year, amount, annualRate, basedOn, isManual, isPaid } = projection;
  const [editing, setEditing] = useState<"amount" | "rate" | null>(null);
  const [value, setValue] = useState("");
  const { mutate, isPending } = useUpdateAccount();

  const ratePct = annualRate * 100;

  function start(field: "amount" | "rate") {
    setValue((field === "amount" ? amount : ratePct).toFixed(2));
    setEditing(field);
  }

  function cancel() {
    setEditing(null);
  }

  function save() {
    const trimmed = value.trim();
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    if (editing === "amount") {
      if (parsed === 0) return;
      mutate({ id: accountId, projectedInterest: trimmed }, { onSuccess: cancel });
    } else {
      if (parsed > 100) return;
      mutate({ id: accountId, annualInterestRate: (parsed / 100).toFixed(4) }, { onSuccess: cancel });
    }
  }

  function resetToAutomatic() {
    mutate({ id: accountId, projectedInterest: null });
  }

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "Enter") save();
    if (e.key === "Escape") cancel();
  }

  return (
    <div className="relative rounded-xl border border-border/60 bg-[var(--tint-amber)] px-5 py-5 overflow-hidden col-span-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--tone-amber)]" />
          <p className="text-[10.5px] uppercase tracking-[0.14em] font-medium text-foreground/55 truncate">
            Projected Interest
          </p>
          {editing === "rate" ? (
            <div className="flex items-center gap-1">
              <Input
                autoFocus
                type="number"
                step="0.01"
                min="0"
                max="100"
                value={value}
                onChange={e => setValue(e.target.value)}
                onKeyDown={onKey}
                disabled={isPending}
                className="h-6 w-20 px-1.5 text-xs"
              />
              <span className="text-[10.5px] text-foreground/55">% APR</span>
              <Button variant="ghost" size="icon" className="h-5 w-5" onClick={save} disabled={isPending}>
                <Check className="h-3 w-3" />
              </Button>
              <Button variant="ghost" size="icon" className="h-5 w-5" onClick={cancel} disabled={isPending}>
                <X className="h-3 w-3" />
              </Button>
            </div>
          ) : basedOn || isManual ? null : (
            <button
              type="button"
              onClick={() => start("rate")}
              className="group inline-flex items-center gap-1 rounded px-1 py-0.5 text-[10.5px] uppercase tracking-[0.14em] font-medium text-foreground/55 hover:text-foreground/80 transition-colors"
            >
              <span>({ratePct.toFixed(ratePct % 1 === 0 ? 0 : 2)}% APR)</span>
              <Pencil className="h-2.5 w-2.5 opacity-0 group-hover:opacity-100 transition-opacity" />
            </button>
          )}
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="About Projected Interest"
                className="inline-flex h-4 w-4 items-center justify-center rounded text-foreground/35 hover:text-foreground/70 transition-colors"
              >
                <Info className="h-3 w-3" />
              </button>
            </TooltipTrigger>
            <TooltipContent>
              An estimate, not actual interest. It takes the yearly rate your last payout gave and applies it to this year&apos;s average balance. Until there is a payout to go by, it uses the rate shown here, which you can edit. You can also type your own amount for this year.
            </TooltipContent>
          </Tooltip>
        </div>
        {!editing && (
          <button
            type="button"
            onClick={() => start("amount")}
            className="h-6 w-6 inline-flex items-center justify-center rounded-md text-foreground/40 hover:text-foreground/80 transition-colors"
            aria-label="Edit projected interest"
          >
            <Pencil className="h-3 w-3" />
          </button>
        )}
      </div>

      {editing === "amount" ? (
        <div className="flex items-center gap-1 mt-2 max-w-xs">
          <Input
            autoFocus
            type="number"
            step="0.01"
            min="0.01"
            aria-label="Projected interest amount"
            value={value}
            onChange={e => setValue(e.target.value)}
            onKeyDown={onKey}
            disabled={isPending}
            className="h-9 text-xl font-display px-1 bg-transparent"
          />
          <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Save" onClick={save} disabled={isPending}>
            <Check className="h-4 w-4" />
          </Button>
          <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Cancel" onClick={cancel} disabled={isPending}>
            <X className="h-4 w-4" />
          </Button>
        </div>
      ) : (
        <p className="font-display text-[1.95rem] leading-tight font-medium tabular-nums mt-2">
          {formatCurrency(amount)}
        </p>
      )}
      <p className="text-xs text-muted-foreground mt-1.5 tabular-nums">
        {isManual
          ? `Your own estimate for ${year}, about ${ratePct.toFixed(1)}% a year. `
          : basedOn
          ? `Estimate for ${year} at ${ratePct.toFixed(1)}% a year, based on the last payout (${formatCurrency(basedOn.amount)} on ${formatDate(basedOn.date)})`
          : `Estimate for ${year} at the saved rate. No past payout to go by yet.`}
        {isPaid && ` The ${year} interest is already recorded.`}
        {isManual && !editing && (
          <button
            type="button"
            onClick={resetToAutomatic}
            disabled={isPending}
            className="underline underline-offset-2 hover:text-foreground transition-colors"
          >
            Use automatic estimate
          </button>
        )}
      </p>
    </div>
  );
}
