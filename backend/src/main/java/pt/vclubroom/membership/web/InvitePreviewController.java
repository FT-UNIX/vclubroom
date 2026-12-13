package pt.vclubroom.membership.web;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.util.HtmlUtils;
import org.springframework.web.util.UriUtils;
import pt.vclubroom.membership.application.InviteCard;
import pt.vclubroom.membership.application.InviteLinkService;

/**
 * #1128 (DV2-4, DV2-9): the head Discord, WhatsApp and the like read for /invite/{token}; nginx sends their bots here.
 * Everything is escaped; people who land here are sent on to the invite page.
 */
@RestController
class InvitePreviewController {

    /** The 1200×630 share card (DV2-10; the frontend ships the file), for the generic card and clubs without a picture. */
    static final String SHARE_CARD = "/share-card.png";

    private final InviteLinkService links;
    private final String publicUrl;

    InvitePreviewController(InviteLinkService links, @Value("${app.public-url}") String publicUrl) {
        this.links = links;
        this.publicUrl = publicUrl.replaceAll("/+$", "");
    }

    @GetMapping(value = "/api/public/invites/{token}/preview.html", produces = MediaType.TEXT_HTML_VALUE)
    ResponseEntity<String> preview(@PathVariable("token") String token) {
        InviteCard card = links.card(token);
        String page = publicUrl + pt.vclubroom.shared.web.AppLinks.invite(UriUtils.encodePathSegment(token, java.nio.charset.StandardCharsets.UTF_8));
        String picture = card.pictureUrl() == null ? publicUrl + SHARE_CARD
            : card.pictureUrl().startsWith("/") ? publicUrl + card.pictureUrl() : card.pictureUrl();
        String size = card.pictureUrl() == null
            ? "<meta property=\"og:image:width\" content=\"1200\">\n<meta property=\"og:image:height\" content=\"630\">\n" : "";
        String html = """
            <!DOCTYPE html>
            <html lang="en"><head><meta charset="utf-8">
            <title>%1$s</title>
            <meta name="robots" content="noindex">
            <meta property="og:type" content="website">
            <meta property="og:site_name" content="Clubroom">
            <meta property="og:title" content="%1$s">
            <meta property="og:description" content="%2$s">
            <meta property="og:image" content="%3$s">
            %5$s<meta property="og:image:alt" content="Clubroom">
            <meta property="og:url" content="%4$s">
            <meta name="twitter:card" content="summary_large_image">
            <meta name="twitter:title" content="%1$s">
            <meta name="twitter:description" content="%2$s">
            <meta name="twitter:image" content="%3$s">
            <meta http-equiv="refresh" content="0; url=%4$s">
            </head><body><a href="%4$s">%1$s</a></body></html>
            """.formatted(esc(card.title()), esc(card.description()), esc(picture), esc(page), size);
        return ResponseEntity.ok().cacheControl(CacheControl.maxAge(java.time.Duration.ofMinutes(5)).cachePublic())
            .header("X-Robots-Tag", "noindex").body(html);
    }

    private static String esc(String s) {
        return HtmlUtils.htmlEscape(s, "UTF-8");
    }
}
