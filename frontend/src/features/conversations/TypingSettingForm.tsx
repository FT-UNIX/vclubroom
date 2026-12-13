import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import { Switch } from "@/shared/ui/switch";
import { describeError } from "@/shared/api/errors";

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
    <div className="max-w-lg space-y-2">
      <label className="flex items-center justify-between gap-4 text-sm">
        <span>Show when I'm typing</span>
        <Switch aria-label="Show when I'm typing" checked={data?.show ?? true} disabled={!data || save.isPending}
                onCheckedChange={(on) => save.mutate(on, { onError: (e) => toast.error(describeError(e)) })} />
      </label>
      <p className="text-sm text-muted-foreground">
        People in the conversation or chat see a line while you write. Never while you're Invisible.
      </p>
    </div>
  );
}
