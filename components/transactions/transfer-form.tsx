"use client";

import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const transferSchema = z.object({
  depositorName: z.string().min(1, "Select who it comes from"),
  recipientName: z.string().min(1, "Select who receives it"),
  amount: z.string().refine(v => parseFloat(v) > 0, "Amount must be positive"),
  date: z.string().min(1, "Pick a date"),
}).refine(d => !d.recipientName || d.depositorName !== d.recipientName, {
  path: ["recipientName"], message: "Pick two different people",
});

export type TransferData = z.infer<typeof transferSchema>;

interface Props {
  members: string[];
  defaultValues: TransferData;
  submitLabel: string;
  isPending: boolean;
  onSubmit: (data: TransferData) => void;
}

export function TransferForm({ members, defaultValues, submitLabel, isPending, onSubmit }: Props) {
  const { control, register, handleSubmit, formState: { errors } } = useForm<TransferData>({
    resolver: zodResolver(transferSchema),
    defaultValues,
  });

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4 pt-2">
      <p className="text-xs text-muted-foreground">
        Moves savings from one person to another. The account balance stays the same.
      </p>
      <div className="grid grid-cols-2 gap-3">
        {([["depositorName", "From"], ["recipientName", "To"]] as const).map(([name, label]) => (
          <div key={name} className="space-y-2">
            <Label htmlFor={`t-${name}`}>{label}</Label>
            <Controller
              control={control}
              name={name}
              render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange}>
                  <SelectTrigger id={`t-${name}`}>
                    <SelectValue placeholder="Select person" />
                  </SelectTrigger>
                  <SelectContent>
                    {members.map(n => <SelectItem key={n} value={n}>{n}</SelectItem>)}
                  </SelectContent>
                </Select>
              )}
            />
            {errors[name] && <p className="text-sm text-destructive">{errors[name].message}</p>}
          </div>
        ))}
      </div>
      <div className="space-y-2">
        <Label htmlFor="t-amount">Amount (₱)</Label>
        <Input id="t-amount" type="number" step="0.01" placeholder="0.00" {...register("amount")} />
        {errors.amount && <p className="text-sm text-destructive">{errors.amount.message}</p>}
      </div>
      <div className="space-y-2">
        <Label htmlFor="t-date">Date</Label>
        <Input id="t-date" type="date" {...register("date")} />
        {errors.date && <p className="text-sm text-destructive">{errors.date.message}</p>}
      </div>
      <Button type="submit" className="w-full" disabled={isPending}>
        {isPending ? "Saving…" : submitLabel}
      </Button>
    </form>
  );
}
