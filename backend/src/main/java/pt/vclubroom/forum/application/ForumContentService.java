package pt.vclubroom.forum.application;

import java.util.Collection;
import java.util.Map;
import java.util.Optional;
import java.util.stream.Collectors;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.forum.api.ForumContent;
import pt.vclubroom.forum.persistence.CommentRepository;
import pt.vclubroom.forum.persistence.PostRepository;
import pt.vclubroom.shared.web.AppLinks;

@Service
class ForumContentService implements ForumContent {

    private static final int EXCERPT = 200;

    private final PostRepository posts;
    private final CommentRepository comments;

    ForumContentService(PostRepository posts, CommentRepository comments) {
        this.posts = posts;
        this.comments = comments;
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<ContentRef> post(UUID postId) {
        return posts.findById(postId).map(p -> new ContentRef(p.clubId(), p.channelId(), p.authorId(),
            p.isDeleted() ? null : excerpt(p.title() == null ? p.body() : p.title() + " — " + p.body()),
            AppLinks.post(p.id()), p.isDeleted(),
            p.isDeleted() ? null : p.title() == null ? p.body() : p.title() + "\n\n" + p.body(),       // #1237
            p.isDeleted() ? java.util.List.of() : p.mediaIds(), p.editedAt(), p.deletedByModerator()));
    }

    @Override
    @Transactional(readOnly = true)
    public Map<UUID, UUID> channelsOf(Collection<UUID> postIds) {
        return postIds.isEmpty() ? Map.of()
            : posts.findAllById(postIds).stream().filter(p -> !p.isDeleted())       // #1320 review, #1482: a deleted post leaves the feed
                .collect(Collectors.toMap(p -> p.id(), p -> p.channelId()));
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<ContentRef> comment(UUID commentId) {
        return comments.findById(commentId).flatMap(c -> posts.findById(c.postId()).map(p ->
            new ContentRef(p.clubId(), p.channelId(), c.authorId(), c.isDeleted() ? null : excerpt(c.body()), AppLinks.post(p.id()),
                c.isDeleted(), c.isDeleted() ? null : c.body(), java.util.List.of(), c.editedAt(), c.deletedByModerator())));
    }

    static String excerpt(String text) {
        String flat = text == null ? "" : text.replaceAll("\\s+", " ").strip();
        return flat.length() <= EXCERPT ? flat : flat.substring(0, EXCERPT - 1) + "…";
    }
}
