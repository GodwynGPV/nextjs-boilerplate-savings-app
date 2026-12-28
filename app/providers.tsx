"use client";

import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError } from "@/lib/fetch-json";
import { TooltipProvider } from "@/components/ui/tooltip";

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(() => new QueryClient({
    // Any failed save or delete tells the user, wherever it was triggered.
    mutationCache: new MutationCache({
      onError: error => {
        if (!(error instanceof ApiError && error.status === 401)) window.alert(`Not saved. ${error.message}`);
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        // A 4xx answer won't change, so only retry network and server errors.
        retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 3,
      },
    },
  }));
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={150}>{children}</TooltipProvider>
    </QueryClientProvider>
  );
}
