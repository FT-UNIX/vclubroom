import { CommunityTab } from "@/features/community";
import { CustomEmojiProvider } from "@/features/emoji";
import { useInChatLayout } from "@/shared/chat";
import { PageHeader } from "@/shared/ui/PageHeader";
import { useShortScreen } from "@/shared/lib/visualViewport";
import { Link } from "@/shared/navigation";

/** `/community` (U-07): everyone on Clubroom, beyond your clubs. A main tab of its own. */
export function CommunityPage() {
  const chat = useInChatLayout();
  const short = useShortScreen();
  return (
    <>
      {/* E58-S05 (design review): a room on a phone gives the title's height to the chat; screen readers keep it */}
      {/* TL-08 (#1089): and on a short screen at every width */}
      <div data-chat-sr="" className={chat ? (short ? "sr-only" : "max-sm:sr-only") : undefined}>
        <PageHeader title="Community" description="Everyone on Clubroom: post, reply and meet people beyond your clubs."
                    actions={<Link to="/rules" className="inline-flex items-center text-link text-sm underline underline-offset-4 pointer-coarse:min-h-11 pointer-coarse:px-2">Rules</Link>} />
      </div>
      <CustomEmojiProvider clubId={null} label="Community"><CommunityTab /></CustomEmojiProvider>
    </>
  );
}
