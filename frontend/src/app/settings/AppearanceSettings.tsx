import { setPlayAnimatedEmoji, usePlayAnimatedEmoji } from "@/shared/lib/playAnimatedEmoji";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Switch } from "@/shared/ui/switch";
import { ThemeToggle } from "@/shared/ui/ThemeToggle";
import { TimeZoneSetting } from "@/features/notifications";

/** E39-S02: clubs' animated emoji play, or show their first frame until hovered. Defaults to off under reduced motion. */
function AnimatedEmojiSetting() {
  const on = usePlayAnimatedEmoji();
  return (
    <div className="flex max-w-xl items-start justify-between gap-4">
      <div>
        <p id="play-animated-emoji" className="text-sm font-medium">Play animated emoji</p>
        <p className="text-sm text-muted-foreground">When off, animated emoji show still and play when you hover over or focus them.</p>
      </div>
      <Switch aria-labelledby="play-animated-emoji" checked={on} onCheckedChange={(value) => setPlayAnimatedEmoji(value)} />
    </div>
  );
}

export function AppearanceSettings() {
  return (
    <>
      <PageHeader title="Appearance and region" />
      <div className="space-y-8">
        <ThemeToggle />
        <AnimatedEmojiSetting />
        <TimeZoneSetting />
      </div>
    </>
  );
}
