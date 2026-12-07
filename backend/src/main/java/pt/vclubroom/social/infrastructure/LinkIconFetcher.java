package pt.vclubroom.social.infrastructure;

import java.io.IOException;
import java.io.InputStream;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import pt.vclubroom.social.application.LinkIcons;

/**
 * Fetches a site's icon for profile links (E42-S04), carefully: https on port 443 only, a host name (never an IP
 * literal) whose every address is public, redirects followed by hand (3 at most) and checked again, short timeouts and
 * small size caps. Tries the page's apple-touch-icon and icon links, then /favicon.ico; SVG is skipped.
 * <p>
 * Known limit: the address is checked before connecting, so a DNS answer that changes in between (rebinding) isn't
 * caught. The fetch only reads an image back and never shows the response to anyone, which keeps that harmless.
 */
@Component
public class LinkIconFetcher implements LinkIcons.Fetcher {

    private static final Logger log = LoggerFactory.getLogger(LinkIconFetcher.class);
    private static final Pattern HOST = Pattern.compile("^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$");
    private static final Pattern LINK_TAG = Pattern.compile("<link\\b[^>]*>", Pattern.CASE_INSENSITIVE);
    private static final Pattern ATTR = Pattern.compile("([a-zA-Z-]+)\\s*=\\s*(\"([^\"]*)\"|'([^']*)'|([^\\s>]+))");
    static final int MAX_PAGE = 512 * 1024;
    static final int MAX_ICON = 256 * 1024;

    private final HttpClient http = HttpClient.newBuilder()
        .followRedirects(HttpClient.Redirect.NEVER)
        .connectTimeout(Duration.ofSeconds(4))
        .build();

    @Override
    public Optional<LinkIcons.Icon> fetch(String host) {
        if (!validHost(host)) {
            return Optional.empty();
        }
        try {
            List<URI> candidates = new ArrayList<>();
            get(URI.create("https://" + host + "/"), MAX_PAGE, "text/html").ifPresent(page ->
                candidates.addAll(iconLinks(new String(page.body(), StandardCharsets.UTF_8), page.uri())));
            candidates.add(URI.create("https://" + host + "/favicon.ico"));
            for (URI candidate : new LinkedHashSet<>(candidates)) {
                Optional<byte[]> bytes = "data".equals(candidate.getScheme()) ? dataUri(candidate.toString())
                    : get(candidate, MAX_ICON, "image/*").map(Page::body);
                Optional<LinkIcons.Icon> icon = bytes.flatMap(IconImages::normalise);
                if (icon.isPresent()) {
                    return icon;
                }
            }
        } catch (RuntimeException e) {
            log.debug("No icon for {}: {}", host, e.getMessage());
        }
        return Optional.empty();
    }

    static boolean validHost(String host) {
        return host != null && HOST.matcher(host).matches();
    }

    /** Every address public: no loopback, private, link-local, CGNAT, multicast, unique-local or reserved ranges. */
    static boolean isPublic(InetAddress address) {
        if (address.isAnyLocalAddress() || address.isLoopbackAddress() || address.isLinkLocalAddress()
            || address.isSiteLocalAddress() || address.isMulticastAddress()) {
            return false;
        }
        byte[] b = address.getAddress();
        if (address instanceof Inet4Address) {
            int a0 = b[0] & 0xff;
            int a1 = b[1] & 0xff;
            return !(a0 == 0 || a0 >= 224 || (a0 == 100 && a1 >= 64 && a1 <= 127) || (a0 == 192 && a1 == 0 && (b[2] & 0xff) == 0)
                || (a0 == 198 && (a1 == 18 || a1 == 19)) || (a0 == 192 && a1 == 0 && (b[2] & 0xff) == 2)
                || (a0 == 198 && a1 == 51 && (b[2] & 0xff) == 100) || (a0 == 203 && a1 == 0 && (b[2] & 0xff) == 113));
        }
        if (address instanceof Inet6Address) {
            int top = b[0] & 0xff;
            boolean mapped = true;                                  // ::ffff:a.b.c.d: judge the IPv4 address
            for (int i = 0; i < 10; i++) {
                mapped &= b[i] == 0;
            }
            if (mapped && (b[10] & 0xff) == 0xff && (b[11] & 0xff) == 0xff) {
                try {
                    return isPublic(InetAddress.getByAddress(new byte[] {b[12], b[13], b[14], b[15]}));
                } catch (UnknownHostException e) {
                    return false;
                }
            }
            return (top & 0xfe) != 0xfc                             // fc00::/7 unique local
                && !(top == 0x20 && (b[1] & 0xff) == 0x01 && (b[2] & 0xff) == 0x0d && (b[3] & 0xff) == 0xb8)   // 2001:db8::/32
                && (top & 0xe0) == 0x20;                            // only global unicast 2000::/3
        }
        return false;
    }

    record Page(URI uri, byte[] body) { }

    private Optional<Page> get(URI uri, int maxBytes, String accept) {
        URI current = uri;
        for (int hop = 0; hop <= 3; hop++) {
            if (!safe(current)) {
                return Optional.empty();
            }
            try {
                HttpRequest request = HttpRequest.newBuilder(current).timeout(Duration.ofSeconds(6))
                    .header("User-Agent", "VirtualClubroom-LinkIcons/1.0").header("Accept", accept).GET().build();
                HttpResponse<InputStream> response = http.send(request, HttpResponse.BodyHandlers.ofInputStream());
                int status = response.statusCode();
                if (status >= 300 && status < 400) {
                    response.body().close();
                    Optional<String> location = response.headers().firstValue("Location");
                    if (location.isEmpty()) {
                        return Optional.empty();
                    }
                    current = current.resolve(location.get().strip());
                    continue;
                }
                try (InputStream body = response.body()) {
                    if (status != 200) {
                        return Optional.empty();
                    }
                    byte[] bytes = body.readNBytes(maxBytes + 1);
                    return bytes.length > maxBytes ? Optional.empty() : Optional.of(new Page(current, bytes));
                }
            } catch (IOException | IllegalArgumentException e) {
                return Optional.empty();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return Optional.empty();
            }
        }
        return Optional.empty();
    }

    private static boolean safe(URI uri) {
        String host = uri.getHost() == null ? null : uri.getHost().toLowerCase(Locale.ROOT);
        if (!"https".equals(uri.getScheme()) || (uri.getPort() != -1 && uri.getPort() != 443) || uri.getUserInfo() != null || !validHost(host)) {
            return false;
        }
        try {
            InetAddress[] addresses = InetAddress.getAllByName(host);
            for (InetAddress address : addresses) {
                if (!isPublic(address)) {
                    return false;
                }
            }
            return addresses.length > 0;
        } catch (UnknownHostException e) {
            return false;
        }
    }

    /** The page's icon links, best first: apple-touch-icon (bigger, PNG), then icons by their largest size. SVG is skipped. */
    static List<URI> iconLinks(String html, URI base) {
        record Found(URI uri, int rank) { }
        List<Found> found = new ArrayList<>();
        Matcher tags = LINK_TAG.matcher(html.length() > MAX_PAGE ? html.substring(0, MAX_PAGE) : html);
        while (tags.find()) {
            String rel = "";
            String href = null;
            String type = "";
            String sizes = "";
            Matcher attrs = ATTR.matcher(tags.group());
            while (attrs.find()) {
                String value = attrs.group(3) != null ? attrs.group(3) : attrs.group(4) != null ? attrs.group(4) : attrs.group(5);
                switch (attrs.group(1).toLowerCase(Locale.ROOT)) {
                    case "rel" -> rel = value.toLowerCase(Locale.ROOT);
                    case "href" -> href = value.strip().replace("&amp;", "&");
                    case "type" -> type = value.toLowerCase(Locale.ROOT);
                    case "sizes" -> sizes = value.toLowerCase(Locale.ROOT);
                    default -> { }
                }
            }
            List<String> rels = List.of(rel.split("\\s+"));
            boolean apple = rels.contains("apple-touch-icon") || rels.contains("apple-touch-icon-precomposed");
            if (href == null || href.isEmpty() || !(apple || rels.contains("icon")) || type.contains("svg") || href.toLowerCase(Locale.ROOT).endsWith(".svg")) {
                continue;
            }
            try {
                URI uri = href.startsWith("data:") ? URI.create(href) : base.resolve(href);
                int size = 0;
                for (String s : sizes.split("\\s+")) {
                    Matcher m = Pattern.compile("^(\\d{1,4})x\\d{1,4}$").matcher(s);
                    if (m.matches()) {
                        size = Math.max(size, Integer.parseInt(m.group(1)));
                    }
                }
                found.add(new Found(uri, (apple ? 10_000 : 0) + Math.min(size, 512)));
            } catch (IllegalArgumentException e) {
                // an address we can't read: skip it
            }
        }
        return found.stream().sorted((a, b) -> Integer.compare(b.rank(), a.rank())).limit(4).map(Found::uri).toList();
    }

    private static Optional<byte[]> dataUri(String uri) {
        int comma = uri.indexOf(',');
        if (comma < 0 || !uri.substring(0, comma).toLowerCase(Locale.ROOT).endsWith(";base64") || uri.length() > MAX_ICON * 2) {
            return Optional.empty();
        }
        try {
            return Optional.of(Base64.getDecoder().decode(uri.substring(comma + 1)));
        } catch (IllegalArgumentException e) {
            return Optional.empty();
        }
    }
}
