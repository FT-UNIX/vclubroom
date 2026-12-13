import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import { SettingSwitch } from "@/shared/ui/instantSave";

const typingKey = ["me", "typing"] as const;

/** Settings › Privacy (E40-S01): "Show when I'm typing", on by default; Invisible never shows it. */
export function TypingSettingForm() {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: typingKey,
    queryFn: async () => (await api.GET("/api/me/typing")).data ?? { show: true },
  });
  const save = useMutation({
    mutationFn: async (show: boolean) => (await api.PUT("/api/me/typing", { body: { show } })).data,
    onSuccess: (saved) => queryClient.setQueryData(typingKey, saved),
  });
  return (
    <div className="max-w-lg">
      {/* errors: SettingSwitch says so, with Retry (SM-2) */}
      <SettingSwitch label="Show when I'm typing" checked={data?.show ?? true} disabled={!data} save={(on) => save.mutateAsync(on)}
                     help="People in the conversation or chat see a line while you write. Never while you're Invisible." />
    </div>
  );
}
