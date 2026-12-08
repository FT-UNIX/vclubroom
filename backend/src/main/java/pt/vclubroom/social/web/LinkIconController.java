package pt.vclubroom.social.web;

import java.time.Duration;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import pt.vclubroom.social.application.LinkIcons;

/** A linked site's icon (E42-S04), 32 or 64 px, served from here so profiles never load anything from other sites. */
@RestController
class LinkIconController {

    private final LinkIcons icons;

    LinkIconController(LinkIcons icons) {
        this.icons = icons;
    }

    @GetMapping("/api/link-icons/{host}")
    ResponseEntity<byte[]> icon(@PathVariable("host") String host, @RequestParam(name = "size", defaultValue = "32") int size) {
        return icons.icon(host, size)
            .map(png -> ResponseEntity.ok().contentType(MediaType.IMAGE_PNG).cacheControl(CacheControl.maxAge(Duration.ofDays(1)).cachePrivate()).body(png))
            // E42-S04: "none yet" must not be cached, or a link saved a second ago keeps the generic icon for an hour
            .orElseGet(() -> ResponseEntity.notFound().cacheControl(icons.checked(host)
                ? CacheControl.maxAge(Duration.ofHours(1)).cachePrivate() : CacheControl.noStore()).build());
    }
}
