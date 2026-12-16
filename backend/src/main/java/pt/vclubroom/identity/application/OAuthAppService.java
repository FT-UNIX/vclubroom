package pt.vclubroom.identity.application;

import java.net.URI;
import java.net.URISyntaxException;
import java.security.SecureRandom;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.oauth2.core.AuthorizationGrantType;
import org.springframework.security.oauth2.core.ClientAuthenticationMethod;
import org.springframework.security.oauth2.server.authorization.client.RegisteredClient;
import org.springframework.security.oauth2.server.authorization.client.RegisteredClientRepository;
import org.springframework.security.oauth2.server.authorization.settings.ClientSettings;
import org.springframework.security.oauth2.server.authorization.settings.OAuth2TokenFormat;
import org.springframework.security.oauth2.server.authorization.settings.TokenSettings;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.shared.error.BusinessRuleException;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.security.ApiScopes;

/**
 * OAuth apps (E20-S04): anyone registers up to three, like 42's intra (D-52). The authorization server keeps each as a
 * registered client; identity.oauth_apps adds its owner and description.
 */
@Service
public class OAuthAppService {

    public static final int MAX_APPS = 3;
    private static final int MAX_REDIRECT_URIS = 5;
    private static final SecureRandom RANDOM = new SecureRandom();

    private final RegisteredClientRepository clients;
    private final JdbcTemplate jdbc;
    private final PasswordEncoder passwordEncoder;
    private final Clock clock;

    OAuthAppService(RegisteredClientRepository clients, JdbcTemplate jdbc, PasswordEncoder passwordEncoder, Clock clock) {
        this.clients = clients;
        this.jdbc = jdbc;
        this.passwordEncoder = passwordEncoder;
        this.clock = clock;
    }

    /**
     * Confidential apps run on a server and get a secret; public ones (single-page, mobile) don't. Every app uses PKCE,
     * asks people's consent, and gets opaque access tokens for an hour; confidential ones also refresh them.
     */
    @Transactional
    public RegisteredApp register(UUID ownerId, AppDetails details, boolean confidential) {
        AppDetails valid = validate(details);
        reserveName(valid.name(), false);                   // a new app isn't Verified yet
        Integer owned = jdbc.queryForObject("select count(*) from identity.oauth_apps where owner_id = ?", Integer.class, ownerId);
        if (owned != null && owned >= MAX_APPS) {
            throw new BusinessRuleException("APP_LIMIT_REACHED", "You already have " + MAX_APPS + " apps. Delete one to register another.");
        }
        Instant now = clock.instant();
        String secret = confidential ? "vcr_secret_" + random(32) : null;
        RegisteredClient.Builder client = RegisteredClient.withId(UUID.randomUUID().toString())
            .clientId("vcr_app_" + random(16))
            .clientIdIssuedAt(now)
            .clientName(valid.name())
            .authorizationGrantType(AuthorizationGrantType.AUTHORIZATION_CODE)
            .redirectUris(uris -> uris.addAll(valid.redirectUris()))
            .scopes(scopes -> {                                               // people choose among them, at consent
                scopes.addAll(AuthorizedAppService.APP_SIGN_IN_SCOPES);
                scopes.addAll(ApiScopes.all());
            })
            .clientSettings(ClientSettings.builder().requireProofKey(true).requireAuthorizationConsent(true).build())
            .tokenSettings(TokenSettings.builder()
                .accessTokenFormat(OAuth2TokenFormat.REFERENCE)
                .accessTokenTimeToLive(Duration.ofHours(1))
                .authorizationCodeTimeToLive(Duration.ofMinutes(5))
                .refreshTokenTimeToLive(Duration.ofDays(30))
                .reuseRefreshTokens(false)                                   // each use replaces it
                .build());
        if (confidential) {
            client.clientSecret(passwordEncoder.encode(secret))
                .clientAuthenticationMethod(ClientAuthenticationMethod.CLIENT_SECRET_BASIC)
                .clientAuthenticationMethod(ClientAuthenticationMethod.CLIENT_SECRET_POST)
                .authorizationGrantType(AuthorizationGrantType.REFRESH_TOKEN);
        } else {
            client.clientAuthenticationMethod(ClientAuthenticationMethod.NONE);
        }
        RegisteredClient registered = client.build();
        clients.save(registered);
        jdbc.update("insert into identity.oauth_apps (id, owner_id, description, homepage_url, created_at) values (?, ?, ?, ?, ?)",
            registered.getId(), ownerId, valid.description(), valid.homepageUrl(), Timestamp.from(now));
        return new RegisteredApp(view(registered.getId()).orElseThrow(), secret);
    }

    @Transactional(readOnly = true)
    public List<AppView> mine(UUID ownerId) {
        return jdbc.queryForList("select id from identity.oauth_apps where owner_id = ? order by created_at", String.class, ownerId)
            .stream().map(id -> view(id).orElseThrow()).toList();
    }

    @Transactional
    public AppView update(UUID ownerId, String appId, AppDetails details) {
        AppDetails valid = validate(details);
        RegisteredClient client = owned(ownerId, appId);
        reserveName(valid.name(), Boolean.TRUE.equals(jdbc.queryForObject(
            "select trusted from identity.oauth_apps where id = ?", Boolean.class, appId)));
        clients.save(RegisteredClient.from(client)
            .clientName(valid.name())
            .redirectUris(uris -> {
                uris.clear();
                uris.addAll(valid.redirectUris());
            })
            .build());
        jdbc.update("update identity.oauth_apps set description = ?, homepage_url = ? where id = ?",
            valid.description(), valid.homepageUrl(), appId);
        return view(appId).orElseThrow();
    }

    /** A confidential app's new secret; the old one stops working. */
    @Transactional
    public RegisteredApp newSecret(UUID ownerId, String appId) {
        RegisteredClient client = owned(ownerId, appId);
        if (client.getClientSecret() == null) {
            throw new BusinessRuleException("APP_IS_PUBLIC", "A public app has no secret: it uses PKCE alone.");
        }
        String secret = "vcr_secret_" + random(32);
        clients.save(RegisteredClient.from(client).clientSecret(passwordEncoder.encode(secret)).build());
        return new RegisteredApp(view(appId).orElseThrow(), secret);
    }

    /** The app is gone, and so is everyone's access through it. */
    @Transactional
    public void delete(UUID ownerId, String appId) {
        owned(ownerId, appId);
        jdbc.update("delete from public.oauth2_registered_client where id = ?", appId);      // and identity.oauth_apps
    }

    private RegisteredClient owned(UUID ownerId, String appId) {
        Boolean mine = jdbc.queryForObject("select exists (select 1 from identity.oauth_apps where id = ? and owner_id = ?)",
            Boolean.class, appId, ownerId);
        RegisteredClient client = Boolean.TRUE.equals(mine) ? clients.findById(appId) : null;
        if (client == null) {
            throw new NotFoundException("APP_NOT_FOUND", "This app isn't available.");
        }
        return client;
    }

    private Optional<AppView> view(String appId) {
        RegisteredClient client = clients.findById(appId);
        if (client == null) {
            return Optional.empty();
        }
        return jdbc.query("select description, homepage_url, created_at, trusted from identity.oauth_apps where id = ?", (rs, row) ->
            new AppView(client.getId(), client.getClientId(), client.getClientName(), rs.getString("description"),
                rs.getString("homepage_url"), client.getRedirectUris().stream().sorted().toList(),
                client.getClientSecret() != null, rs.getTimestamp("created_at").toInstant(), rs.getBoolean("trusted")), appId).stream().findFirst();
    }

    /** An app as Admin › Apps lists it (E31-S03): with its owner. */
    public record AdminAppView(AppView app, java.util.UUID ownerId) { }

    /** Every registered app, newest first, for admins (/api/admin is admins only). */
    @Transactional(readOnly = true)
    public List<AdminAppView> all() {
        return jdbc.query("select id, owner_id from identity.oauth_apps order by created_at desc", (rs, n) ->
                java.util.Map.entry(rs.getString("id"), rs.getObject("owner_id", java.util.UUID.class)))
            .stream().map(e -> view(e.getKey()).map(v -> new AdminAppView(v, e.getValue())).orElse(null))
            .filter(java.util.Objects::nonNull).toList();
    }

    /**
     * U-23: "trusted" is now only a Verified mark (admins checked the app), shown on the consent screen and in Connected
     * apps. It no longer adds claims or scopes: every app asks for platform:identity the same way and gets it by consent.
     */
    @Transactional
    public AppView setTrusted(String appId, boolean trusted) {
        if (jdbc.update("update identity.oauth_apps set trusted = ? where id = ?", trusted, appId) == 0) {
            throw new pt.vclubroom.shared.error.NotFoundException("APP_NOT_FOUND", "This app isn't available.");
        }
        return view(appId).orElseThrow();
    }

    /** "42" as a token of its own or starting the name ("42 Intra", "42Intra"), on the name before digits are folded. */
    private static final java.util.regex.Pattern RESERVED_42 = java.util.regex.Pattern.compile("^42|(?<![0-9\\p{L}])42(?![0-9])");

    /** The code review on #581: letters that pass for Latin ones in a name (Cyrillic, digits), folded before the check. */
    private static final java.util.Map<Integer, Character> LOOK_ALIKES = java.util.Map.ofEntries(
        java.util.Map.entry((int) '0', 'o'), java.util.Map.entry((int) '1', 'l'), java.util.Map.entry((int) '|', 'l'),
        java.util.Map.entry(0x430, 'a'), java.util.Map.entry(0x432, 'b'), java.util.Map.entry(0x441, 'c'),
        java.util.Map.entry(0x501, 'd'), java.util.Map.entry(0x435, 'e'), java.util.Map.entry(0x43D, 'h'),
        java.util.Map.entry(0x456, 'i'), java.util.Map.entry(0x458, 'j'), java.util.Map.entry(0x43A, 'k'),
        java.util.Map.entry(0x4CF, 'l'), java.util.Map.entry(0x43C, 'm'), java.util.Map.entry(0x43E, 'o'),
        java.util.Map.entry(0x440, 'p'), java.util.Map.entry(0x455, 's'), java.util.Map.entry(0x442, 't'),
        java.util.Map.entry(0x443, 'y'), java.util.Map.entry(0x445, 'x'), java.util.Map.entry(0x3BF, 'o'),
        java.util.Map.entry(0x3B9, 'i'), java.util.Map.entry(0x3BD, 'v'));

    /** NFKC, without format and zero-width characters, lower case. */
    static String plain(String name) {
        return java.text.Normalizer.normalize(name, java.text.Normalizer.Form.NFKC)
            .replaceAll("[\\p{Cf}\\p{Cc}\\x{200B}-\\x{200D}\\x{2060}\\x{FEFF}]", "").toLowerCase(java.util.Locale.ROOT);
    }

    /** {@link #plain}, with look-alikes folded: what a reader would take the name for ("C1ubroom", "Сlubroom"). */
    static String folded(String name) {
        String n = plain(name);
        StringBuilder out = new StringBuilder(n.length());
        n.codePoints().forEach(c -> {
            Character latin = LOOK_ALIKES.get(c);
            if (latin != null) {
                out.append(latin.charValue());
            } else {
                out.appendCodePoint(c);
            }
        });
        return out.toString();
    }

    /**
     * DV-37 (#1026): "Clubroom" and "42" in an app's name make it look first-party ("Clubroom Team", "42 Intra") on the
     * consent page, so only apps Clubroom admins checked (Verified) may use them.
     */
    private static void reserveName(String name, boolean verified) {
        if (!verified && (folded(name).contains("clubroom") || RESERVED_42.matcher(plain(name)).find())) {
            throw new InvalidRequestException("APP_NAME_RESERVED",
                "Only apps Clubroom admins have checked can use “Clubroom” or “42” in their name. Pick another name.");
        }
    }

    private static AppDetails validate(AppDetails d) {
        String name = d.name() == null ? "" : d.name().strip();
        if (name.isEmpty() || name.length() > 80) {
            throw new InvalidRequestException("APP_NAME_INVALID", "Give the app a name of up to 80 characters.");
        }
        if (name.codePoints().anyMatch(c -> Character.getType(c) == Character.CONTROL || Character.getType(c) == Character.FORMAT)) {
            // the code review on #581: no bidi or zero-width characters to disguise a name (words for the design lead)
            throw new InvalidRequestException("APP_NAME_INVALID", "An app's name can't have invisible or control characters.");
        }
        String description = d.description() == null || d.description().isBlank() ? null : d.description().strip();
        if (description != null && description.length() > 500) {
            throw new InvalidRequestException("APP_DESCRIPTION_INVALID", "Describe the app in up to 500 characters.");
        }
        String homepage = d.homepageUrl() == null || d.homepageUrl().isBlank() ? null : d.homepageUrl().strip();
        if (homepage != null && (homepage.length() > 300 || !webUrl(homepage))) {
            throw new InvalidRequestException("APP_HOMEPAGE_INVALID", "The homepage must be an https:// address.");
        }
        List<String> uris = d.redirectUris() == null ? List.of() : d.redirectUris().stream().map(String::strip)
            .filter(u -> !u.isEmpty()).distinct().toList();
        if (uris.isEmpty() || uris.size() > MAX_REDIRECT_URIS || !uris.stream().allMatch(OAuthAppService::redirectUri)) {
            throw new InvalidRequestException("APP_REDIRECT_URIS_INVALID",
                "Give one to " + MAX_REDIRECT_URIS + " redirect URIs: https://, http://localhost, or an app's own scheme like com.example.app:/callback.");
        }
        return new AppDetails(name, description, homepage, uris);
    }

    /** https://, or http:// on this computer for development. */
    private static boolean webUrl(String value) {
        try {
            URI uri = new URI(value);
            return uri.getHost() != null && ("https".equals(uri.getScheme())
                || "http".equals(uri.getScheme()) && Set.of("localhost", "127.0.0.1", "[::1]").contains(uri.getHost()));
        } catch (URISyntaxException e) {
            return false;
        }
    }

    /** A web address as above, or a mobile app's private-use scheme (RFC 8252: reverse domain, with a dot); no fragment. */
    private static boolean redirectUri(String value) {
        try {
            URI uri = new URI(value);
            if (uri.getFragment() != null || uri.getScheme() == null || value.length() > 200) {
                return false;
            }
            return webUrl(value) || uri.getScheme().contains(".") && !uri.getScheme().startsWith("http");
        } catch (URISyntaxException e) {
            return false;
        }
    }

    private static String random(int bytes) {
        byte[] value = new byte[bytes];
        RANDOM.nextBytes(value);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(value);
    }
}
