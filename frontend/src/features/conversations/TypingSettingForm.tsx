import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Skeleton } from "@/shared/ui/skeleton";
import { failedLoad } from "@/shared/ui/failedLoad";
import { api } from "@/shared/api/client";
import { SettingSwitch } from "@/shared/ui/instantSave";

const typingKey = ["me", "typing"] as const;

/** Settings › Privacy (E40-S01): "Show when I'm typing", on by default; Invisible never shows it. */
export function TypingSettingForm() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: typingKey,
    queryFn: async () => (await api.GET("/api/me/typing")).data ?? { show: true },
  });
  const { data } = query;
  const save = useMutation({
    mutationFn: async (show: boolean) => (await api.PUT("/api/me/typing", { body: { show } })).data,
    onSuccess: (saved) => queryClient.setQueryData(typingKey, saved),
  });
  // PV-1 (#1439): never a position the server didn't send: a skeleton while it loads, and a failure says so with Try again
  if (query.isPending) return <Skeleton aria-hidden="true" className="h-14 max-w-lg rounded-xl" />;
  const failed = failedLoad(query, "this setting", { compact: true });
  if (failed || !data) return failed;
  return (
    <div className="max-w-lg">
      {/* errors: SettingSwitch says so, with Retry (SM-2) */}
      <SettingSwitch label="Show when I'm typing" checked={data.show ?? true} save={(on) => save.mutateAsync(on)}
                     help="People in the conversation or chat see a line while you write. Never while you're Invisible." />
    </div>
  );
}
