import { QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useEffect } from "react";
import { followSessionAcrossTabs } from "@/shared/lib/sessionTabs";
import { useThemeStore } from "@/shared/lib/theme";
import { Toaster } from "@/shared/ui/sonner";
import { queryClient } from "./queryClient";

export function Providers({ children }: { children: ReactNode }) {
  const theme = useThemeStore((state) => state.theme);
  useEffect(() => followSessionAcrossTabs(queryClient), []);   // #1083: every tab follows the one session
  return (
    <QueryClientProvider client={queryClient}>
      {children}
      <Toaster theme={theme} />
    </QueryClientProvider>
  );
}