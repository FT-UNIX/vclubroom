package pt.vclubroom.forum.application;

import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.forum.domain.Comment;
import pt.vclubroom.forum.domain.Post;
import pt.vclubroom.forum.domain.ReactionTarget;
import pt.vclubroom.forum.persistence.CommentRepository;
import pt.vclubroom.forum.persistence.PostRepository;
import pt.vclubroom.forum.persistence.ReactionRepository;
import pt.vclubroom.realtime.api.RealtimePublisher;
import pt.vclubroom.shared.error.BusinessRuleException;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.security.Actor;
import pt.vclubroom.space.api.ChannelAccess;
import pt.vclubroom.space.api.SpaceAccessPolicy;

/**
 * Adding and removing reactions (forum.md §8.3). Both are idempotent, so the SPA can toggle optimistically and
 * simply retry. Same access as commenting: write access in the post's channel, current era only. The new counts
 * are pushed: a post's to its channel's feed, a comment's to its post's thread.
 */
@Service
public class ReactionService {

    private final PostRepository posts;
    private final CommentRepository comments;
    private final ReactionRepository reactions;
    private final ReactionSummary summary;
    private final SpaceAccessPolicy spaceAccess;
    private final ForumProperties properties;
    private final RealtimePublisher realtime;
    private final pt.vclubroom.emoji.api.EmojiCatalog customEmoji;

    ReactionService(PostRepository posts, CommentRepository comments, ReactionRepository reactions,
                    ReactionSummary summary, SpaceAccessPolicy spaceAccess, ForumProperties properties,
                    RealtimePublisher realtime, pt.vclubroom.emoji.api.EmojiCatalog customEmoji) {
        this.posts = posts;
        this.comments = comments;
        this.reactions = reactions;
        this.summary = summary;
        this.spaceAccess = spaceAccess;
        this.properties = properties;
        this.realtime = realtime;
        this.customEmoji = customEmoji;
    }

    /** The reactions of the target afterwards, as the viewer sees them. */
    public record ReactionState(Map<String, Long> counts, Set<String> mine) { }

    @Transactional
    public ReactionState react(Actor actor, ReactionTarget target, UUID targetId, String code, boolean add) {
        String emoji = properties.toEmoji(code);                                              // E32-S04: any one emoji
        if (emoji == null) {
            throw new InvalidRequestException("UNKNOWN_REACTION", "A reaction is one emoji.");
        }
        Post post = postOf(target, targetId);
        ChannelAccess access = spaceAccess.forChannel(post.channelId(), actor).requireWrite();   // CHANNEL_WRITE_DENIED
        if (!access.isCurrentEra(post.era())) {                                             // BR-15
            throw new BusinessRuleException("HISTORY_READ_ONLY", "Posts from previous eras are read-only.");
        }
        if (add && pt.vclubroom.emoji.api.EmojiCatalog.isToken(emoji) && !customEmoji.exists(access.clubId(), emoji)) {
            throw new InvalidRequestException("UNKNOWN_REACTION", "This club has no emoji called " + emoji + ".");   // E39-S02
        }
        if (add) {
            reactions.addIfAbsent(target, targetId, actor.userId(), emoji);
        } else {
            reactions.remove(target, targetId, actor.userId(), emoji);
        }
        ReactionSummary.Reactions now = summary.of(target, targetId, actor.userId());
        realtime.toTopic(target == ReactionTarget.POST ? ForumTopics.channelPosts(post.channelId()) : ForumTopics.post(post.id()),
            "reactions.changed", Map.of("targetType", target.name(), "targetId", targetId, "counts", now.counts()));
        return new ReactionState(now.counts(), now.mine());
    }

    private Post postOf(ReactionTarget target, UUID targetId) {
        UUID postId = switch (target) {
            case POST -> targetId;
            case COMMENT -> comments.findById(targetId)
                .filter(c -> !c.isDeleted())
                .map(Comment::postId)
                .orElseThrow(() -> new NotFoundException("COMMENT_NOT_FOUND", "This comment isn't available."));
        };
        return posts.findById(postId)
            .filter(p -> !p.isDeleted())
            .orElseThrow(() -> new NotFoundException("POST_NOT_FOUND", "This post isn't available."));
    }
}
