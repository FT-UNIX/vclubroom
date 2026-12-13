import { cn } from "@/shared/lib/utils";
import { Badge } from "@/shared/ui/badge";
import type { Tone } from "./requestStatus";

// HR-5: Waiting for you in the warning colour (the yellow fill until the --warning token lands), Done in success, the
// rest neutral; the word is always there, so colour is never the only signal
const TONE: Record<Tone, string> = {
  warning: "",
  success: "border-transparent bg-live/15 text-live-ink",
  neutral: "",
};

/** A request's status pill (HR-5). */
export function TicketStatusBadge({ pill, tone }: { pill: string; tone: Tone }) {
  return <Badge variant={tone === "warning" ? "default" : tone === "success" ? "outline" : "secondary"} className={cn(TONE[tone])}>{pill}</Badge>;
}
