"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchJson, sendJson } from "@/lib/fetch-json";
import type { AccountWithAnalytics, InsertAccount } from "@/lib/db/schema";

export function useAccounts() {
  return useQuery<AccountWithAnalytics[]>({
    queryKey: ["accounts"],
    queryFn: () => fetchJson("/api/accounts"),
  });
}

export function useAccount(id: number) {
  return useQuery<AccountWithAnalytics>({
    queryKey: ["accounts", id],
    queryFn: () => fetchJson(`/api/accounts/${id}`),
  });
}

export function useCreateAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: InsertAccount) =>
      sendJson("POST", "/api/accounts", data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["accounts"] }),
  });
}

export function useUpdateAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...data }: { id: number; name?: string; owner?: string | null; biannualLimit?: string | null; annualInterestRate?: string; projectedInterest?: string | null }) =>
      sendJson("PATCH", `/api/accounts/${id}`, data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["accounts"] });
    },
  });
}

export function useDeleteAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => fetchJson<void>(`/api/accounts/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["accounts"] }),
  });
}
