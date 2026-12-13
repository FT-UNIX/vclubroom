package pt.vclubroom.conversation.application;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import pt.vclubroom.identity.api.UserSummary;

/**
 * One direct message (E27), as one participant sees it. Deleted: body null. system: a line the app writes in a group
 * ("Ada added Bob"), shown differently and never edited. E38-S01: the message it replies to, and reactions (counts
 * without people across a block from the viewer, and the viewer's own), so each participant gets their own copy.
 * E38-S02: attachments, with links only the participants are given (private files, short-lived links). E38-S03: the
 * #1203: fromBlocked: its author is someone I blocked (the app collapses the line). Mentions: the
 * people the body's {@code <@id>} tokens mention, so clients show their current names. E58: clientNonce, the id the
 * author's app gave it before sending (null when it gave none), so that app matches its pending copy.
 */
public record DirectMessageView(long id, UUID conversationId, UserSummary author, String body, Instant createdAt,
                                Instant editedAt, boolean deleted, boolean system, ReplyPreview replyTo,
                                Map<String, Long> reactionCounts, List<String> myReactions,
                                List<pt.vclubroom.media.api.MediaView> media, List<UserSummary> mentions,
                                UUID clientNonce, boolean fromBlocked) {

    /** What a reply quotes: who and the start of what they said (null once deleted). */
    /**
     * The message mine answers. #1405: one written before the viewer joined shows neither its author nor its words
     * ({@code beforeYouJoined}), as the rest of the conversation from then.
     */
    /**
     * #1405: its own schema name, as chat's and rooms' ReplyPreview have none of beforeYouJoined (one name kept only
     * one of the three in the API description). author and body are null when deleted or from before you joined.
     */
    @io.swagger.v3.oas.annotations.media.Schema(name = "DirectMessageReplyPreview")
    public record ReplyPreview(@io.swagger.v3.oas.annotations.media.Schema(requiredMode = io.swagger.v3.oas.annotations.media.Schema.RequiredMode.REQUIRED) long id,
                               @io.swagger.v3.oas.annotations.media.Schema(requiredMode = io.swagger.v3.oas.annotations.media.Schema.RequiredMode.REQUIRED,
                                   types = {"object", "null"}) UserSummary author,
                               @io.swagger.v3.oas.annotations.media.Schema(requiredMode = io.swagger.v3.oas.annotations.media.Schema.RequiredMode.REQUIRED,
                                   types = {"string", "null"}) String body,
                               @io.swagger.v3.oas.annotations.media.Schema(requiredMode = io.swagger.v3.oas.annotations.media.Schema.RequiredMode.REQUIRED) boolean deleted,
                               @io.swagger.v3.oas.annotations.media.Schema(requiredMode = io.swagger.v3.oas.annotations.media.Schema.RequiredMode.REQUIRED) boolean beforeYouJoined) { }
}
