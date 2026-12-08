package pt.vclubroom.chat.application;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import pt.vclubroom.identity.api.UserSummary;
import pt.vclubroom.media.api.MediaView;

/**
 * A chat message. A deleted message keeps its place with body null. E58: replyTo, the message it answers (as direct
 * messages show it); reactionCounts and myReactions. Pushed to the channel as one payload for every follower, so a push
 * counts every reaction and has myReactions empty; an HTTP answer is the caller's own copy, counted without people
 * across a block from them, with their own reactions.
 */
public record ChatMessageView(long id, UUID channelId, int era, UserSummary author, String body, List<MediaView> media,
                              UUID clientNonce, boolean deleted, Instant createdAt, Instant editedAt, String systemKind,
                              ReplyPreview replyTo, Map<String, Long> reactionCounts, List<String> myReactions) {

    /** What a reply quotes: who and the start of what they said (null once deleted). */
    public record ReplyPreview(long id, UserSummary author, String body, boolean deleted) { }
}
