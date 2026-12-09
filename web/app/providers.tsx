"use client";
import { QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { createQueryClient } from "@/app/queryClient";
import { useThemeStore } from "@/shared/lib/theme";
import { Toaster } from "@/shared/ui/sonner";
import { TooltipProvider } from "@/shared/ui/tooltip";

/** As the SPA's Providers (frontend/src/app/providers.tsx), with one query client per request on the server, never shared between visitors. */
export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(createQueryClient);
  const theme = useThemeStore((state) => state.theme);
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        {children}
        <Toaster theme={theme} />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
