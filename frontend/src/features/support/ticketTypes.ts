import {
  AccessibilityIcon, BugIcon, CircleQuestionMarkIcon, FlagIcon, LightbulbIcon, LockIcon, type LucideIcon, MessageSquareIcon,
  UserCogIcon,
} from "lucide-react";
import type { TicketType } from "./api";

/** The form's choices, in this order. The browser goes with the types that set `withBrowser`. */
export const TICKET_TYPES: { type: TicketType; label: string; description: string; icon: LucideIcon; withBrowser?: boolean }[] = [
  // help-requests.md HR-3
  { type: "BUG", label: "Something doesn't work", description: "A page, button or feature behaves wrongly or shows an error.", icon: BugIcon, withBrowser: true },
  { type: "QUESTION", label: "A question", description: "You're not sure how something works.", icon: CircleQuestionMarkIcon },
  { type: "SUGGESTION", label: "An idea", description: "Something that would make Clubroom better.", icon: LightbulbIcon },
  { type: "ACCOUNT", label: "My account or a club", description: "Joining, ownership, a club to restore, logging in, wrong name or picture from 42.", icon: UserCogIcon },
  { type: "PRIVACY", label: "Privacy or my data", description: "A copy of your data, a correction, or deleting your account. We answer within 30 days.", icon: LockIcon },   // HQ-2
  { type: "ACCESSIBILITY", label: "Accessibility", description: "Hard or impossible to use, for example with a screen reader or only a keyboard.", icon: AccessibilityIcon, withBrowser: true },
  { type: "REPORT", label: "Someone's behaviour", description: "Something that happened across several places, or outside one post.", icon: FlagIcon },
  { type: "OTHER", label: "Something else", description: "Anything that doesn't fit above.", icon: MessageSquareIcon },
];

export function typeLabel(type: TicketType | undefined): string {
  return TICKET_TYPES.find((t) => t.type === type)?.label ?? "Request";
}
