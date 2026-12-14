package pt.vclubroom.goals.events;

import java.time.LocalDate;
import java.util.Set;
import java.util.UUID;

/** E36-S02, NT-T6: an item is due today; recipients joined its goal and haven't finished it. Sent once per item. */
public record GoalItemDueSoon(UUID clubId, String clubSlug, String clubName, UUID goalId, String goalTitle, UUID itemId, String itemTitle,
                              LocalDate dueOn, Set<UUID> recipients) {
}
