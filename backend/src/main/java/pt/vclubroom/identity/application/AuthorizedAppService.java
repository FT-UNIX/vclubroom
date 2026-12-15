package pt.vclubroom.identity.application;

import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import pt.vclubroom.shared.error.InvalidRequestException;
import pt.vclubroom.shared.error.NotFoundException;
import pt.vclubroom.shared.security.ApiScopes;

/**
 * The apps people let in (E20-S05): what an app asks for at consent, the apps someone authorized, and taking that back.
 * Reads the authorization server's tables, where principal_name is the user's id. First-party platforms (E28-S03, e.g.
 * UC.OS) have no row in identity.oauth_apps: they're shown as made by Clubroom, with their sign-in scope.
 */
@Service
public class AuthorizedAppService {

    /** Scopes beside the API's areas that people consent to: the first-party client's own sign-in (E28-S03). */
    public static final List<String> FIRST_PARTY_SCOPES = List.of("uc-os:connect");

    /**
     * U-23: whether you're a 42 student, your 42 login (even when hidden on your profile: you allowed it) and your status.
     * Any app may ask; only consent gives it (formerly trusted apps only, E31-S03).
     */
    public static final String PLATFORM_SCOPE = "platform:identity";

    /**
     * Sign-in scopes every app may ask for (E31): "openid" gives it an ID token with the standard claims,
     * "clubs:roles" adds my clubs and roles (membership's SignInClaims), and platform:identity the 42 details (U-23).
     */
    public static final List<String> APP_SIGN_IN_SCOPES = List.of("openid", "clubs:roles", PLATFORM_SCOPE);

    private final JdbcTemplate jdbc;

    AuthorizedAppService(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** For the consent page: the app behind clientId, and the scopes it asks for that exist (others are ignored). */
    @Transactional(readOnly = true)
    public ConsentRequestView consentRequest(UUID userId, String clientId, String scope) {
        Set<String> requested = new LinkedHashSet<>(Arrays.asList(scope == null || scope.isBlank() ? new String[0] : scope.trim().split("\\s+")));
        // #1026: never show fewer than asked. The authorization server refuses an app's unknown scopes first
        // (invalid_scope), so an unknown one here is a call made by hand; it fails rather than being left out.
        if (!known().containsAll(requested)) {
            throw new InvalidRequestException("UNKNOWN_SCOPE", "This app asks for access Clubroom doesn't have.");
        }
        Set<String> asked = new LinkedHashSet<>(known());
        asked.retainAll(requested);
        if (asked.stream().anyMatch(FIRST_PARTY_SCOPES::contains)) {
            asked.remove("openid");                         // a first-party sign-in scope already says it (E28-S03)
        }
        return jdbc.query("""
                select rc.id, rc.client_id, rc.client_name, a.description, a.homepage_url,
                       coalesce(u.display_name, 'Clubroom') as display_name, u.handle as owner_handle, rc.redirect_uris,
                       coalesce(a.trusted, true) as verified,
                       (select me.ft_login from identity.users me where me.id = cast(? as uuid)) as ft_login,
                       (select c.authorities from public.oauth2_authorization_consent c
                        where c.registered_client_id = rc.id and c.principal_name = ?) as granted
                from public.oauth2_registered_client rc
                left join identity.oauth_apps a on a.id = rc.id
                left join identity.users u on u.id = a.owner_id
                where rc.client_id = ?
                """, (rs, row) -> new ConsentRequestView(rs.getString("client_id"), rs.getString("client_name"),
                rs.getString("description"), rs.getString("homepage_url"), rs.getString("display_name"), rs.getString("owner_handle"),
                List.copyOf(asked), scopes(rs.getString("granted")), rs.getBoolean("verified"), rs.getString("ft_login"),
                hosts(rs.getString("redirect_uris"))),
                userId.toString(), userId.toString(), clientId)
            .stream().findFirst()
            .orElseThrow(() -> new NotFoundException("APP_NOT_FOUND", "This app isn't available."));
    }

    @Transactional(readOnly = true)
    public List<AuthorizedAppView> list(UUID userId) {
        return jdbc.query("""
            select rc.id, rc.client_name, a.homepage_url, c.authorities, coalesce(a.trusted, true) as verified
            from public.oauth2_authorization_consent c
            join public.oauth2_registered_client rc on rc.id = c.registered_client_id
            left join identity.oauth_apps a on a.id = rc.id
            where c.principal_name = ?
            order by rc.client_name
            """, (rs, row) -> new AuthorizedAppView(rs.getString("id"), rs.getString("client_name"),
            rs.getString("homepage_url"), scopes(rs.getString("authorities")), rs.getBoolean("verified")), userId.toString());
    }

    /** The app loses access: its tokens stop working, and it must ask again. */
    @Transactional
    public void revoke(UUID userId, String appId) {
        int consents = jdbc.update("delete from public.oauth2_authorization_consent where registered_client_id = ? and principal_name = ?",
            appId, userId.toString());
        int authorizations = jdbc.update("delete from public.oauth2_authorization where registered_client_id = ? and principal_name = ?",
            appId, userId.toString());
        if (consents + authorizations == 0) {
            throw new NotFoundException("APP_NOT_FOUND", "This app has no access to your account.");
        }
    }

    /**
     * Every app this person allowed loses its access (a password reset, an access restore: #1399's revocation).
     * Disabling an account only pauses them (#1251, U-243), so this isn't used there.
     */
    @Transactional
    public void revokeAll(UUID userId) {
        jdbc.update("delete from public.oauth2_authorization_consent where principal_name = ?", userId.toString());
        jdbc.update("delete from public.oauth2_authorization where principal_name = ?", userId.toString());
    }

    /** "SCOPE_profile:read,SCOPE_forum:read" → known scopes, in the catalogue's order. */
    private static List<String> scopes(String authorities) {
        if (authorities == null) {
            return List.of();
        }
        Set<String> granted = new LinkedHashSet<>(Arrays.stream(authorities.split(",")).map(a -> a.replaceFirst("^SCOPE_", "")).toList());
        boolean firstParty = granted.stream().anyMatch(FIRST_PARTY_SCOPES::contains);   // which already says sign-in
        return known().stream().filter(granted::contains).filter(s -> !(firstParty && "openid".equals(s))).toList();
    }

    /** What may be shown and consented to: apps' sign-in (E31), the API's areas, then first-party sign-in scopes. */
    private static List<String> known() {
        return java.util.stream.Stream.of(APP_SIGN_IN_SCOPES, ApiScopes.all(), FIRST_PARTY_SCOPES).flatMap(List::stream).distinct().toList();
    }

    /** The distinct hosts of a client's redirect addresses (comma-separated, as Spring stores them), in order. */
    static List<String> hosts(String redirectUris) {
        if (redirectUris == null || redirectUris.isBlank()) return List.of();
        return Arrays.stream(redirectUris.split(","))
            .map(String::strip)
            .map(uri -> {
                try {
                    String host = java.net.URI.create(uri).getHost();
                    return host == null ? uri : host;
                } catch (IllegalArgumentException e) {
                    return uri;
                }
            })
            .distinct()
            .toList();
    }

}
