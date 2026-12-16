package pt.vclubroom.chat.application;

import java.time.Clock;
import java.util.List;
import java.util.UUID;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.chat.domain.ChatMessage;
import pt.vclubroom.chat.persistence.ChatMessageRepository;
import pt.vclubroom.media.api.MediaCatalog;
import pt.vclubroom.media.api.MediaPurpose;
import pt.vclubroom.realtime.api.RealtimePublisher;
import pt.vclubroom.shared.error.BusinessRuleException;
import pt.vclubroom.shared.error.ForbiddenException;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.security.Actor;
import pt.vclubroom.space.api.ChannelAccess;
import pt.vclubroom.space.api.ChannelType;
import pt.vclubroom.space.api.SpaceAccessPolicy;

/**
 * Chat (chat.md §7): sending, history, edit and delete. Access is the space module's, as for the forum: read to
 * follow a room, write to talk, and only in the current era (BR-15). Every change is pushed after the commit.
 */
@Service
public class ChatService {

    private final ChatMessageRepository messages;
    private final SpaceAccessPolicy spaceAccess;
    private final MediaCatalog mediaCatalog;
    private final ChatMessageAssembler assembler;
    private final RealtimePublisher realtime;
    private final Clock clock;
    private final pt.vclubroom.club.api.ClubCatalog clubs;
    private final pt.vclubroom.social.api.Presence presence;
    private final pt.vclubroom.identity.api.UserDirectory users;
    private final pt.vclubroom.shared.realtime.TypingThrottle typing;
    private final pt.vclubroom.emoji.api.EmojiCatalog customEmoji;
    private final org.springframework.jdbc.core.JdbcTemplate jdbc;
    private final pt.vclubroom.identity.api.Blocks blocks;

    /** #1334: each reader's own queue, so typing never crosses a block (the channel's topic can't tell readers apart). */
    static final String QUEUE = "/queue/chat";

    ChatService(ChatMessageRepository messages, SpaceAccessPolicy spaceAccess, MediaCatalog mediaCatalog,
                ChatMessageAssembler assembler, RealtimePublisher realtime, Clock clock, pt.vclubroom.club.api.ClubCatalog clubs,
                pt.vclubroom.social.api.Presence presence, pt.vclubroom.identity.api.UserDirectory users,
                pt.vclubroom.emoji.api.EmojiCatalog customEmoji, org.springframework.jdbc.core.JdbcTemplate jdbc,
                pt.vclubroom.identity.api.Blocks blocks) {
        this.blocks = blocks;
        this.customEmoji = customEmoji;
        this.jdbc = jdbc;
        this.clubs = clubs;
        this.presence = presence;
        this.users = users;
        this.typing = new pt.vclubroom.shared.realtime.TypingThrottle(clock);
        this.messages = messages;
        this.spaceAccess = spaceAccess;
        this.mediaCatalog = mediaCatalog;
        this.assembler = assembler;
        this.realtime = realtime;
        this.clock = clock;
    }

    static String topic(UUID channelId) {
        return "/topic/channels/" + channelId + "/messages";
    }

    @Transactional
    public ChatMessageView send(Actor actor, UUID channelId, SendMessageCommand cmd) {
        ChannelAccess access = spaceAccess.forChannel(channelId, actor).requireType(ChannelType.CHAT).requireWrite();
        var existing = messages.findByChannelIdAndAuthorIdAndClientNonce(channelId, actor.userId(), cmd.clientNonce());
        if (existing.isPresent()) {
            return assembler.toView(existing.get(), actor.userId());      // a retry: the same message, not a new one
        }
        if (cmd.replyToId() != null && messages.findById(cmd.replyToId())
            .filter(m -> m.channelId().equals(channelId) && m.systemKind() == null && !m.isDeleted()).isEmpty()) {
            throw new InvalidRequestException("REPLY_NOT_FOUND", "The message you're replying to isn't in this channel.");
        }
        List<UUID> mediaIds = cmd.mediaIds() == null ? List.of() : cmd.mediaIds();
        ChatMessage message = ChatMessage.reply(channelId, access.spaceId(), access.clubId(), access.currentEra(),
            actor.userId(), cmd.body(), mediaIds, cmd.clientNonce(), cmd.replyToId(), clock.instant());   // EMPTY_MESSAGE
        mediaCatalog.attach(mediaIds, actor.userId(), MediaPurpose.CHAT_ATTACHMENT);          // BR-19
        messages.save(message);                                           // IDENTITY: the id is assigned now
        realtime.toTopic(topic(channelId), "message.created", shared(message));
        return assembler.toView(message, actor.userId());
    }

    /** #1522 (NIT): the message my send with this nonce made, for the send that lost a race to it. */
    @Transactional(readOnly = true)
    public java.util.Optional<ChatMessageView> sent(Actor actor, UUID channelId, UUID clientNonce) {
        spaceAccess.forChannel(channelId, actor).requireType(ChannelType.CHAT).requireRead();
        return messages.findByChannelIdAndAuthorIdAndClientNonce(channelId, actor.userId(), clientNonce)
            .map(m -> assembler.toView(m, actor.userId()));
    }

    /** E40-S01: who's typing in a chat channel, for its followers. The author's own message ends it on their screens. */
    public record TypingView(UUID channelId, pt.vclubroom.identity.api.UserSummary user) { }

    /**
     * E40-S01: I'm typing in this channel. Pushed to its followers unless I'm Invisible or turned it off, at most every
     * two seconds; only where I may write, and only in the current era.
     */
    @Transactional(readOnly = true)
    public void typing(Actor actor, UUID channelId) {
        spaceAccess.forChannel(channelId, actor).requireType(ChannelType.CHAT).requireWrite();
        if (!typing.allow(actor.userId(), channelId) || !presence.showsTyping(actor.userId())) {
            return;
        }
        var me = users.findById(actor.userId()).orElse(null);
        if (me == null) {
            return;
        }
        // #1334: only to who has the channel open (its topic, whose subscription checked their read access to the
        // channel), each on their own queue, never across a block either way, never to myself (F406-2, F406-3).
        java.util.Set<UUID> except = new java.util.HashSet<>(blocks.blockedBy(actor.userId()));
        except.addAll(blocks.blockersOf(actor.userId()));
        except.add(actor.userId());
        realtime.toSubscribersOf(topic(channelId), except, QUEUE, "chat.typing", new TypingView(channelId, me));
    }

    /**
     * E36-S03: a system row in the club's default chat channel, about someone. Idempotent through its nonce (events come
     * at least once); does nothing when the club has no such channel.
     */
    @Transactional
    public void announce(UUID clubId, UUID aboutId, String kind, String body, UUID nonce) {
        var channel = spaceAccess.defaultChannel(clubId, ChannelType.CHAT).orElse(null);
        if (channel == null || messages.findByChannelIdAndAuthorIdAndClientNonce(channel.channelId(), aboutId, nonce).isPresent()) {
            return;
        }
        ChatMessage message = ChatMessage.system(channel.channelId(), channel.spaceId(), clubId, clubs.require(clubId).currentEra(),
            aboutId, kind, body, nonce, clock.instant());
        messages.save(message);
        realtime.toTopic(topic(channel.channelId()), "message.created", shared(message));
    }

    /** Oldest first for display; era = null for every era. */
    @Transactional(readOnly = true)
    public ChatPage history(Actor actor, UUID channelId, Integer era, Long before, int limit) {
        spaceAccess.forChannel(channelId, actor).requireType(ChannelType.CHAT).requireRead();
        long cursor = before == null ? Long.MAX_VALUE : before;
        Limit oneMore = Limit.of(limit + 1);
        List<ChatMessage> rows = era == null
            ? messages.findPage(channelId, cursor, oneMore)
            : messages.findPageInEra(channelId, era, cursor, oneMore);
        List<ChatMessage> page = rows.size() > limit ? rows.subList(0, limit) : rows;
        Long nextBefore = rows.size() > limit ? page.getLast().id() : null;
        return new ChatPage(assembler.toViews(page.reversed(), actor.userId()), nextBefore);
    }

    /** The author, in the current era of a room they may still write in. */
    @Transactional
    public ChatMessageView edit(Actor actor, long messageId, String body) {
        ChatMessage message = load(messageId);
        ChannelAccess access = spaceAccess.forChannel(message.channelId(), actor).requireWrite();
        requireCurrentEra(access, message);
        message.edit(actor.userId(), body, clock.instant());                                   // CANNOT_EDIT
        realtime.toTopic(topic(message.channelId()), "message.updated", shared(message));
        return assembler.toView(message, actor.userId());
    }

    /**
     * E58: my reaction with one emoji (or one of the club's custom emoji) added or taken back, idempotently. As for
     * writing: only people who may write in the channel, only in the current era, never on a deleted message or a
     * system row. #1688: the channel gets message.reactions with the shared copy (as message.updated, without what differs
     * by reader), and each reader refetches the counts as they may see them (GET /api/messages/{messageId}); new clients
     * read only id and channelId, an older tab replaces the message with it. This answer is mine.
     */
    @Transactional
    public ChatMessageView react(Actor actor, long messageId, String emoji, boolean add) {
        boolean custom = pt.vclubroom.emoji.api.EmojiCatalog.isToken(emoji);
        if (!custom && !pt.vclubroom.shared.text.Emoji.isSingle(emoji)) {
            throw new InvalidRequestException("REACTION_INVALID", "Pick one emoji.");
        }
        ChatMessage message = load(messageId);
        ChannelAccess access = spaceAccess.forChannel(message.channelId(), actor).requireWrite();   // CHANNEL_WRITE_DENIED
        requireCurrentEra(access, message);
        if (message.systemKind() != null || message.isDeleted()) {
            throw new InvalidRequestException("CANNOT_REACT", "You can't react to this message.");
        }
        if (add && custom && !customEmoji.exists(access.clubId(), emoji)) {
            throw new InvalidRequestException("REACTION_INVALID", "This club has no emoji called " + emoji + ".");   // E39-S02
        }
        if (add) {
            jdbc.update("""
                insert into chat.reactions (message_id, user_id, emoji, created_at) values (?, ?, ?, ?)
                on conflict do nothing""", messageId, actor.userId(), emoji, java.sql.Timestamp.from(clock.instant()));
        } else {
            jdbc.update("delete from chat.reactions where message_id = ? and user_id = ? and emoji = ?", messageId, actor.userId(), emoji);
        }
        realtime.toTopic(topic(message.channelId()), "message.reactions", shared(message));
        return assembler.toView(message, actor.userId());
    }

    /** The author, or a moderator of the space; never in an earlier era. */
    @Transactional
    public ChatMessageView delete(Actor actor, long messageId) {
        ChatMessage message = load(messageId);
        ChannelAccess access = spaceAccess.forChannel(message.channelId(), actor).requireRead();
        boolean author = message.authorId().equals(actor.userId()) && access.canWrite() && message.systemKind() == null;
        if (!author && !access.canModerate()) {
            throw new ForbiddenException("CANNOT_DELETE", "You cannot delete this message.");
        }
        requireCurrentEra(access, message);
        message.softDelete(actor.userId(), clock.instant());
        realtime.toTopic(topic(message.channelId()), "message.deleted", shared(message));
        return assembler.toView(message, actor.userId());
    }

    /**
     * #1688: one message as I may see it (a reaction push's refetch): its channel a chat I may read, reactions without
     * the people blocked either way. Gone or unreadable: MESSAGE_NOT_FOUND alike.
     */
    @Transactional(readOnly = true)
    public ChatMessageView one(Actor actor, long messageId) {
        ChatMessage message = load(messageId);
        ChannelAccess access;
        try {
            access = spaceAccess.forChannel(message.channelId(), actor);
        } catch (NotFoundException | ForbiddenException hidden) {
            throw notFound();
        }
        if (access.type() != ChannelType.CHAT || !access.canRead()) {
            throw notFound();
        }
        return assembler.toView(message, actor.userId());
    }

    /** The channel's copy (#1688): what's the same for every reader, so without reactionCounts and myReactions. */
    private TopicMessage shared(ChatMessage message) {
        ChatMessageView v = assembler.toView(message);
        return new TopicMessage(v.id(), v.channelId(), v.era(), v.author(), v.body(), v.media(), v.clientNonce(),
            v.deleted(), v.createdAt(), v.editedAt(), v.systemKind(), v.replyTo());
    }

    /** A message on the channel's topic: ChatMessageView without what differs by reader (#1688). */
    record TopicMessage(long id, UUID channelId, int era, pt.vclubroom.identity.api.UserSummary author, String body,
                        List<pt.vclubroom.media.api.MediaView> media, UUID clientNonce, boolean deleted,
                        java.time.Instant createdAt, java.time.Instant editedAt, String systemKind,
                        ChatMessageView.ReplyPreview replyTo) { }

    private static NotFoundException notFound() {
        return new NotFoundException("MESSAGE_NOT_FOUND", "This message isn't available.");
    }

    private ChatMessage load(long messageId) {
        return messages.findById(messageId)
            .orElseThrow(() -> new NotFoundException("MESSAGE_NOT_FOUND", "This message isn't available."));
    }

    private static void requireCurrentEra(ChannelAccess access, ChatMessage message) {
        if (!access.isCurrentEra(message.era())) {                                            // BR-15
            throw new BusinessRuleException("HISTORY_READ_ONLY", "Messages from previous eras are read-only.");
        }
    }
}
