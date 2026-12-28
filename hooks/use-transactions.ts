"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchJson, sendJson } from "@/lib/fetch-json";
import type { Transaction, InsertTransaction, UpdateTransaction } from "@/lib/db/schema";

// Older deposits may point at an account that no longer exists.
export type CalendarTransaction = Transaction & { account: { id: number; name: string } | null };

export function useTransactions(accountId: number) {
  return useQuery<Transaction[]>({
    queryKey: ["transactions", accountId],
    queryFn: () => fetchJson(`/api/accounts/${accountId}/transactions`),
  });
}

export function useCreateTransaction(accountId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Omit<InsertTransaction, "accountId">) =>
      sendJson("POST", `/api/accounts/${accountId}/transactions`, data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["transactions", accountId] });
      qc.invalidateQueries({ queryKey: ["accounts", accountId] });
      qc.invalidateQueries({ queryKey: ["accounts"] });
      qc.invalidateQueries({ queryKey: ["calendar"] });
    },
  });
}

export function useUpdateTransaction(accountId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: number; data: UpdateTransaction }) =>
      sendJson("PATCH", `/api/transactions/${id}`, data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["transactions", accountId] });
      qc.invalidateQueries({ queryKey: ["accounts", accountId] });
      qc.invalidateQueries({ queryKey: ["accounts"] });
      qc.invalidateQueries({ queryKey: ["calendar"] });
    },
  });
}

export function useDeleteTransaction(accountId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => fetchJson<void>(`/api/transactions/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["transactions", accountId] });
      qc.invalidateQueries({ queryKey: ["accounts", accountId] });
      qc.invalidateQueries({ queryKey: ["accounts"] });
      qc.invalidateQueries({ queryKey: ["calendar"] });
    },
  });
}

export function useCalendarTransactions() {
  return useQuery<CalendarTransaction[]>({
    queryKey: ["calendar"],
    queryFn: () => fetchJson("/api/calendar"),
  });
}
