package pt.vclubroom.identity.infrastructure.oauth;

import pt.vclubroom.shared.web.AppLinks;
import tools.jackson.databind.ObjectMapper;
import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.source.ImmutableJWKSet;
import com.nimbusds.jose.jwk.source.JWKSource;
import com.nimbusds.jose.proc.SecurityContext;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Conditional;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.authentication.ProviderManager;
import org.springframework.security.core.AuthenticationException;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.oauth2.core.OAuth2AccessToken;
import org.springframework.security.oauth2.core.OAuth2TokenIntrospectionClaimNames;
import org.springframework.security.oauth2.core.oidc.OidcIdToken;
import org.springframework.security.oauth2.core.oidc.OidcUserInfo;
import org.springframework.security.oauth2.server.authorization.oidc.authentication.OidcUserInfoAuthenticationContext;
import org.springframework.security.oauth2.server.resource.authentication.OpaqueTokenAuthenticationProvider;
import org.springframework.security.oauth2.server.resource.introspection.BadOpaqueTokenException;
import org.springframework.security.oauth2.server.resource.introspection.OAuth2IntrospectionAuthenticatedPrincipal;
import org.springframework.security.oauth2.server.resource.introspection.OpaqueTokenIntrospector;
import org.springframework.security.oauth2.server.resource.web.BearerTokenAuthenticationEntryPoint;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;
import org.springframework.security.jackson.SecurityJacksonModules;
import org.springframework.security.oauth2.core.oidc.endpoint.OidcParameterNames;
import org.springframework.security.oauth2.jwt.JwtEncoder;
import org.springframework.security.oauth2.jwt.NimbusJwtEncoder;
import org.springframework.security.oauth2.server.authorization.JdbcOAuth2AuthorizationConsentService;
import org.springframework.security.oauth2.server.authorization.JdbcOAuth2AuthorizationService;
import org.springframework.security.oauth2.server.authorization.OAuth2Authorization;
import org.springframework.security.oauth2.server.authorization.OAuth2AuthorizationConsentService;
import org.springframework.security.oauth2.server.authorization.OAuth2AuthorizationService;
import org.springframework.security.oauth2.server.authorization.client.JdbcRegisteredClientRepository;
import org.springframework.security.oauth2.server.authorization.client.RegisteredClientRepository;
import org.springframework.security.config.annotation.web.configurers.oauth2.server.authorization.OAuth2AuthorizationServerConfigurer;
import org.springframework.security.oauth2.server.authorization.jackson.OAuth2AuthorizationServerJacksonModule;
import org.springframework.security.oauth2.server.authorization.settings.AuthorizationServerSettings;
import org.springframework.security.oauth2.server.authorization.token.JwtEncodingContext;
import org.springframework.security.oauth2.server.authorization.token.OAuth2TokenCustomizer;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.context.SecurityContextHolderFilter;
import org.springframework.security.web.context.SecurityContextRepository;
import org.springframework.security.web.savedrequest.NullRequestCache;
import org.springframework.security.web.util.matcher.MediaTypeRequestMatcher;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;
import pt.vclubroom.identity.domain.AuthProvider;
import pt.vclubroom.identity.persistence.UserRepository;

/**
 * Spring Authorization Server (E20-S04, E20-S05): apps send people to /oauth2/authorize, people log in to the app as
 * usual and consent on /oauth/consent (the SPA, answering through ConsentAnswerFilter), then apps exchange the code at
 * /oauth2/token. Its stores are in
 * PostgreSQL, so every backend instance shares them. With a signing key configured (E28-S01), it's also an OpenID
 * Connect provider: discovery at /.well-known/openid-configuration, RS256 ID tokens, the JWKS at /oauth2/jwks.
 */
@Configuration
class OAuthServerConfig {

    @Bean
    RegisteredClientRepository registeredClients(JdbcTemplate jdbc) {
        return new JdbcRegisteredClientRepository(jdbc);
    }

    /** Who signed in to an app is kept as JSON: with our principals among the classes read back (PrincipalMixins). */
    @Bean
    OAuth2AuthorizationService authorizations(JdbcTemplate jdbc, RegisteredClientRepository clients) {
        JdbcOAuth2AuthorizationService service = new JdbcOAuth2AuthorizationService(jdbc, clients);
        // E29: Jackson 3. Our two principals are allowed by name; the format of rows written before stays readable.
        var allowed = tools.jackson.databind.jsontype.BasicPolymorphicTypeValidator.builder()
            .allowIfSubType(pt.vclubroom.identity.infrastructure.security.ClubroomOAuth2User.class)
            .allowIfSubType(pt.vclubroom.identity.infrastructure.security.LocalPrincipal.class);
        tools.jackson.databind.json.JsonMapper json = tools.jackson.databind.json.JsonMapper.builder()
            .addModules(SecurityJacksonModules.getModules(OAuthServerConfig.class.getClassLoader(), allowed))
            .addModule(new OAuth2AuthorizationServerJacksonModule())
            .addModule(new PrincipalMixins())
            .build();
        var rows = new JdbcOAuth2AuthorizationService.JsonMapperOAuth2AuthorizationRowMapper(clients, json);
        var parameters = new JdbcOAuth2AuthorizationService.JsonMapperOAuth2AuthorizationParametersMapper(json);
        service.setAuthorizationRowMapper(rows);
        service.setAuthorizationParametersMapper(parameters);
        return new SignInStampingAuthorizations(service);               // E28-S02: auth_time and amr
    }

    @Bean
    OAuth2AuthorizationConsentService consents(JdbcTemplate jdbc, RegisteredClientRepository clients) {
        return new JdbcOAuth2AuthorizationConsentService(jdbc, clients);
    }

    @Bean
    OidcSigningKeys oidcSigningKeys(@Value("${app.oidc.signing-key:}") String key, @Value("${app.oidc.next-signing-key:}") String next) {
        return OidcSigningKeys.from(key, next);
    }

    /** The JWKS (E28-S01): the current key and the next one. Without a configured key, Spring Boot's own throwaway key. */
    @Bean
    @Conditional(OidcKeyConfigured.class)
    JWKSource<SecurityContext> oidcJwkSource(OidcSigningKeys keys) {
        return new ImmutableJWKSet<>(new JWKSet(List.copyOf(keys.published())));
    }

    /** ID tokens are signed with the current key only (with two keys in the JWKS, the choice would be ambiguous). */
    @Bean
    @Conditional(OidcKeyConfigured.class)
    JwtEncoder oidcJwtEncoder(OidcSigningKeys keys) {
        return new NimbusJwtEncoder(new ImmutableJWKSet<>(new JWKSet(keys.current().orElseThrow())));
    }

    /** #1251: the introspection answer, inactive while the token's person isn't an active account. */
    private static org.springframework.security.authentication.AuthenticationProvider pausedWhileDisabled(
            org.springframework.security.authentication.AuthenticationProvider introspection, OAuthAccessTokens appTokens) {
        return new org.springframework.security.authentication.AuthenticationProvider() {
            @Override
            public org.springframework.security.core.Authentication authenticate(org.springframework.security.core.Authentication request) {
                var answer = (org.springframework.security.oauth2.server.authorization.authentication.OAuth2TokenIntrospectionAuthenticationToken)
                    introspection.authenticate(request);
                if (answer == null || !answer.getTokenClaims().isActive() || appTokens.ownerActive(answer.getToken())) {
                    return answer;
                }
                return new org.springframework.security.oauth2.server.authorization.authentication.OAuth2TokenIntrospectionAuthenticationToken(
                    answer.getToken(), (org.springframework.security.core.Authentication) answer.getPrincipal(),
                    org.springframework.security.oauth2.server.authorization.OAuth2TokenIntrospection.builder().build());
            }

            @Override
            public boolean supports(Class<?> type) {
                return introspection.supports(type);
            }
        };
    }

    /**
     * U-243 A: a disabled account's apps are paused, not revoked, so nothing is minted while it's disabled (an
     * authorization code's exchange or a refresh: invalid_grant), and the refresh token works again after Enable.
     * Every client's access tokens are references (OAuthAppService, FirstPartyClients), so this is the one place a
     * token is made.
     */
    @Bean
    OAuth2TokenCustomizer<org.springframework.security.oauth2.server.authorization.token.OAuth2TokenClaimsContext>
            pausedAccountsGetNoTokens(UserRepository users) {
        return context -> {
            if (context.getAuthorization() == null) {
                return;
            }
            UUID userId;
            try {
                userId = UUID.fromString(context.getAuthorization().getPrincipalName());
            } catch (IllegalArgumentException e) {
                return;
            }
            if (users.findById(userId).map(u -> u.status() != pt.vclubroom.identity.domain.UserStatus.ACTIVE).orElse(true)) {
                throw new org.springframework.security.oauth2.core.OAuth2AuthenticationException(
                    new org.springframework.security.oauth2.core.OAuth2Error(
                        org.springframework.security.oauth2.core.OAuth2ErrorCodes.INVALID_GRANT, "The account is disabled.", null));
            }
        };
    }

    /**
     * The claims first-party platforms need (E28-S02), with UC.OS's types: status (a string), ft_linked and ft_active
     * (JSON booleans; ft_active only when linked), preferred_username always and login (the 42 login) only when linked,
     * and amr (a JSON array) and auth_time (a JSON number, E28-S04) from the sign-in stamped on the authorization, in
     * place of Spring Authorization Server's own session time: when the sign-in completed, after the code step.
     */
    @Bean
    OAuth2TokenCustomizer<JwtEncodingContext> idTokenClaims(UserRepository users, org.springframework.jdbc.core.JdbcTemplate jdbc,
                                                            java.util.List<pt.vclubroom.identity.api.SignInClaims> moduleClaims) {
        return context -> {
            if (!OidcParameterNames.ID_TOKEN.equals(context.getTokenType().getValue())) {
                return;
            }
            context.getClaims().claims(claims -> claims.remove("auth_time"));
            OAuth2Authorization authorization = context.getAuthorization();
            if (authorization == null) {
                return;
            }
            if (authorization.getAttribute(SignInStampingAuthorizations.AUTH_TIME) instanceof String at) {
                // A Date, as Spring Authorization Server's own: the JWT gets it as a number of seconds, and the claims
                // stored with the authorization read it back (neither a Long nor an Instant works for both).
                context.getClaims().claim("auth_time", java.util.Date.from(java.time.Instant.ofEpochSecond(Long.parseLong(at))));
            }
            UUID userId;
            try {
                userId = UUID.fromString(authorization.getPrincipalName());
            } catch (IllegalArgumentException e) {
                return;
            }
            // U-23 (owner: "a norm, not specific case exceptions"): the same rule for every app. The 42 details (status,
            // ft_linked, ft_active, login) only with platform:identity, or the first-party client's uc-os:connect, both
            // allowed on the consent screen; being verified (formerly trusted) adds nothing.
            java.util.Set<String> granted = authorization.getAuthorizedScopes();
            boolean app = !granted.contains(pt.vclubroom.identity.application.AuthorizedAppService.PLATFORM_SCOPE)
                && !granted.contains("uc-os:connect");
            users.findById(userId).ifPresent(user -> {
                context.getClaims().claim("preferred_username", user.handle());   // U-15: the Clubroom name; key on sub
                if (user.displayName() != null) {
                    context.getClaims().claim("name", user.displayName());
                }
                if (app) {
                    return;
                }
                boolean linked = user.fortyTwoLinked();                          // E37-S01: the link, not how it was made
                context.getClaims().claim("status", user.status().name().toLowerCase(Locale.ROOT));
                context.getClaims().claim("ft_linked", linked);
                if (linked) {
                    context.getClaims().claim("login", user.ftLogin());
                    if (user.ftActive() != null) {
                        context.getClaims().claim("ft_active", user.ftActive());
                    }
                }
            });
            for (pt.vclubroom.identity.api.SignInClaims extra : moduleClaims) {                   // E31-S02, e.g. "clubs"
                if (authorization.getAuthorizedScopes().contains(extra.scope())) {
                    context.getClaims().claim(extra.claim(), extra.valueFor(userId));
                }
            }
            if (authorization.getAttribute(SignInStampingAuthorizations.AMR) instanceof String amr) {
                // An ArrayList: the ID token's claims are stored with the authorization, whose JSON reads back only
                // allow-listed types (not List.of's).
                context.getClaims().claim("amr", new ArrayList<>(Arrays.asList(amr.trim().split("\\s+"))));
            }
        };
    }

    @Bean
    AuthorizationServerSettings authorizationServerSettings(@Value("${app.public-url}") String publicUrl) {
        return AuthorizationServerSettings.builder().issuer(publicUrl).build();
    }

    /**
     * The authorization server's endpoints, before every other chain. They use the app's own login session; someone
     * not logged in is sent to the app's login page, which brings them back here.
     */
    @Bean
    @Order(0)
    SecurityFilterChain authorizationServerFilterChain(HttpSecurity http, SecurityContextRepository sessions, ObjectMapper json,
                                                       OidcSigningKeys keys, Clock clock, OAuthAccessTokens appTokens,
                                                       AuthorizationServerSettings settings,
                                                       pt.vclubroom.identity.application.SessionRevocationService revocation,
                                                       pt.vclubroom.shared.config.Cutover cutover,
                                                       pt.vclubroom.identity.application.RustSessions rustSessions,
                                                       pt.vclubroom.identity.persistence.UserRepository userRepository,
                                                       @org.springframework.beans.factory.annotation.Value("${app.session.idle:14d}") java.time.Duration idle,
                                                       @org.springframework.beans.factory.annotation.Value("${app.session.absolute:14d}") java.time.Duration absolute)
        throws Exception {
        OAuth2AuthorizationServerConfigurer server = new OAuth2AuthorizationServerConfigurer();
        http
            .securityMatcher(server.getEndpointsMatcher())
            .with(server, s -> {
                s.authorizationEndpoint(endpoint -> endpoint.consentPage(AppLinks.oauthConsent())
                    .authenticationProviders(providers -> providers.forEach(provider -> {
                        if (provider instanceof org.springframework.security.oauth2.server.authorization.authentication.OAuth2AuthorizationCodeRequestAuthenticationProvider codes) {
                            codes.setAuthorizationConsentRequired(OAuthServerConfig::consentRequired);   // E31-S01
                        }
                    }))
                    .errorResponseHandler(new AuthorizationErrorHandler()));                   // DV-39 (#1026)
                if (keys.enabled()) {
                    s.oidc(oidc -> oidc.userInfoEndpoint(info -> info.userInfoMapper(OAuthServerConfig::userInfo)));  // E28-S01
                }
                // #1251 (U-243, the code review): a disabled person's tokens are paused, so introspection says inactive
                s.tokenIntrospectionEndpoint(endpoint -> endpoint.authenticationProviders(providers -> providers.replaceAll(
                    provider -> provider instanceof org.springframework.security.oauth2.server.authorization.authentication.OAuth2TokenIntrospectionAuthenticationProvider
                        ? pausedWhileDisabled(provider, appTokens) : provider)));
            })
            .authorizeHttpRequests(auth -> auth.anyRequest().authenticated())
            .securityContext(ctx -> ctx.securityContextRepository(sessions))
            .requestCache(cache -> cache.requestCache(new NullRequestCache()))
            .addFilterBefore(new pt.vclubroom.identity.infrastructure.security.SessionClockFilter(revocation, clock, idle, absolute, cutover, json),
                SecurityContextHolderFilter.class)                                                 // #1188-1: the same limits here
            .addFilterAfter(new pt.vclubroom.identity.infrastructure.security.RustSessionAuthenticationFilter(rustSessions,
                userRepository, clock, json), SecurityContextHolderFilter.class)                         // #1610 B: Rust sessions too
            .addFilterAfter(new ConsentAnswerFilter(json, clock), SecurityContextHolderFilter.class)
            .addFilterAfter(new ReauthenticationFilter(clock, rustSessions), ConsentAnswerFilter.class)       // E28-S04
            .cors(cors -> cors.configurationSource(endpointCors()))
            .exceptionHandling(ex -> {
                if (keys.enabled()) {                    // #603: apps call /userinfo, not browsers: 401, never the login page
                    ex.defaultAuthenticationEntryPointFor(new BearerTokenAuthenticationEntryPoint(),
                        PathPatternRequestMatcher.withDefaults().matcher(settings.getOidcUserInfoEndpoint()));
                }
                ex.defaultAuthenticationEntryPointFor(OAuthServerConfig::toLogin, new MediaTypeRequestMatcher(MediaType.TEXT_HTML));
            });
        if (keys.enabled()) {
            // #603: apps' access tokens are opaque (revocable), so /userinfo looks them up in the store instead of decoding
            // a JWT. The OIDC configurer turns on oauth2ResourceServer().jwt() itself, and Spring Security refuses jwt() and
            // opaqueToken() together, so the opaque-token authentication goes in as the jwt() configurer's own manager:
            // no JwtDecoder is used. It gives a BearerTokenAuthentication carrying the raw token, which the UserInfo
            // provider looks up again by value.
            AuthenticationManager opaque = new ProviderManager(new OpaqueTokenAuthenticationProvider(accessTokens(appTokens)));
            http.oauth2ResourceServer(rs -> rs.jwt(jwt -> jwt.authenticationManager(opaque)));
        }
        return http.build();
    }

    /** Claims of the ID token that describe the token or the sign-in, not the person: left out of /userinfo. */
    private static final Set<String> TOKEN_CLAIMS = Set.of("iss", "aud", "exp", "iat", "nbf", "jti", "nonce", "azp", "at_hash",
        "c_hash", "sid", "auth_time", "amr", "acr");

    /**
     * /userinfo (#603) answers with the person's claims from the ID token issued with this access token: the same ones
     * the app got at sign-in (sub, preferred_username, name; the 42 details and clubs only with the consent they need).
     * Spring Authorization Server's default would keep only the standard "profile" scope's claims, which apps can't ask
     * for here, so they would get sub alone.
     */
    static OidcUserInfo userInfo(OidcUserInfoAuthenticationContext context) {
        OAuth2Authorization.Token<OidcIdToken> idToken = context.getAuthorization().getToken(OidcIdToken.class);
        Map<String, Object> claims = new LinkedHashMap<>(idToken.getToken().getClaims());
        claims.keySet().removeAll(TOKEN_CLAIMS);
        return new OidcUserInfo(claims);
    }

    /**
     * Apps' opaque access tokens (#603), by the same rule as on /api (OAuthAccessTokens): in the authorization server's
     * store, an access token neither expired nor revoked, of a person whose account is still active. Its principal is
     * the person (sub) with the token's scopes as SCOPE_ authorities.
     */
    static OpaqueTokenIntrospector accessTokens(OAuthAccessTokens appTokens) {
        return token -> {
            OAuth2Authorization authorization = appTokens.usableAuthorization(token)
                .orElseThrow(() -> new BadOpaqueTokenException("The access token is unknown, expired or revoked, or its account inactive"));
            OAuth2AccessToken accessToken = authorization.getAccessToken().getToken();
            Map<String, Object> attributes = new LinkedHashMap<>();
            attributes.put(OAuth2TokenIntrospectionClaimNames.ACTIVE, true);
            attributes.put(OAuth2TokenIntrospectionClaimNames.SUB, authorization.getPrincipalName());
            attributes.put(OAuth2TokenIntrospectionClaimNames.CLIENT_ID, authorization.getRegisteredClientId());
            attributes.put(OAuth2TokenIntrospectionClaimNames.SCOPE, new ArrayList<>(accessToken.getScopes()));
            if (accessToken.getIssuedAt() != null) {
                attributes.put(OAuth2TokenIntrospectionClaimNames.IAT, accessToken.getIssuedAt());
            }
            if (accessToken.getExpiresAt() != null) {
                attributes.put(OAuth2TokenIntrospectionClaimNames.EXP, accessToken.getExpiresAt());
            }
            List<GrantedAuthority> authorities = accessToken.getScopes().stream()
                .<GrantedAuthority>map(scope -> new SimpleGrantedAuthority("SCOPE_" + scope)).toList();
            return new OAuth2IntrospectionAuthenticatedPrincipal(authorization.getPrincipalName(), attributes, authorities);
        };
    }

    /**
     * As the authorization server's own rule, except that asking for "openid" alone needs consent too (E31-S01): an app
     * learns who you are only after you allow it once.
     */
    static boolean consentRequired(org.springframework.security.oauth2.server.authorization.authentication.OAuth2AuthorizationCodeRequestAuthenticationContext context) {
        if (!context.getRegisteredClient().getClientSettings().isRequireAuthorizationConsent()) {
            return false;
        }
        var consent = context.getAuthorizationConsent();
        return consent == null || !consent.getScopes().containsAll(context.getAuthorizationRequest().getScopes());
    }

    private static void toLogin(HttpServletRequest request, HttpServletResponse response, AuthenticationException e)
        throws IOException {
        String back = request.getRequestURI() + (request.getQueryString() == null ? "" : "?" + request.getQueryString());
        response.sendRedirect(AppLinks.login() + "?returnTo=" + URLEncoder.encode(back, StandardCharsets.UTF_8));
    }

    /** Single-page apps exchange codes and revoke tokens from their own origin, without cookies. */
    private static UrlBasedCorsConfigurationSource endpointCors() {
        CorsConfiguration cors = new CorsConfiguration();
        cors.setAllowedOriginPatterns(List.of("*"));
        cors.setAllowedMethods(List.of("POST"));
        cors.setAllowedHeaders(List.of(HttpHeaders.AUTHORIZATION, HttpHeaders.CONTENT_TYPE));
        cors.setAllowCredentials(false);
        cors.setMaxAge(3600L);
        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/oauth2/token", cors);
        source.registerCorsConfiguration("/oauth2/revoke", cors);
        return source;
    }
}
