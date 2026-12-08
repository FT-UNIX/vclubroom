import { CommunityTab } from "@/features/community";
import { CustomEmojiProvider } from "@/features/emoji";
import { useInChatLayout } from "@/shared/chat";
import { PageHeader } from "@/shared/ui/PageHeader";

/** `/community` (U-07): everyone on Virtual Clubroom, beyond your clubs. A main tab of its own. */
export function CommunityPage() {
  const chat = useInChatLayout();
  return (
    <>
      {/* E58-S05 (design review): a room on a phone gives the title's height to the chat; screen readers keep it */}
      <div className={chat ? "max-sm:sr-only" : undefined}>
        {/* E59-S03: no description on a phone, as in People's frame there, so the People · Posts chips don't move */}
        <PageHeader title="Community" description={<span className="max-sm:hidden">Everyone on Virtual Clubroom: post, reply and meet people beyond your clubs.</span>} />
      </div>
      <CustomEmojiProvider clubId={null} label="Community"><CommunityTab /></CustomEmojiProvider>
    </>
  );
}
