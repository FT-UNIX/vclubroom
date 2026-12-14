package pt.vclubroom.identity.infrastructure.oauth;

import java.util.LinkedHashSet;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.security.oauth2.core.OAuth2AccessToken;
import org.springframework.security.oauth2.server.authorization.OAuth2Authorization;
import org.springframework.security.oauth2.server.authorization.OAuth2AuthorizationService;
import org.springframework.security.oauth2.server.authorization.OAuth2TokenType;
import org.springframework.stereotype.Component;
import pt.vclubroom.identity.application.AuthenticatedToken;
import pt.vclubroom.identity.application.BearerTokens;
import pt.vclubroom.identity.domain.PersonalAccessToken;
import pt.vclubroom.identity.domain.UserStatus;
import pt.vclubroom.identity.persistence.UserRepository;
import pt.vclubroom.shared.security.ApiScopes;

/**
 * Apps' access tokens (E20-S05): opaque, looked up in the authorization server's store, valid for an hour until revoked.
 * They act as the person who let the app in, within the scopes they consented to.
 */
@Component
class OAuthAccessTokens implements BearerTokens {

    private final OAuth2AuthorizationService authorizations;
    private final UserRepository users;

    OAuthAccessTokens(OAuth2AuthorizationService authorizations, UserRepository users) {
        this.authorizations = authorizations;
        this.users = users;
    }

    @Override
    public Optional<AuthenticatedToken> authenticate(String rawToken) {
        if (rawToken.startsWith(PersonalAccessToken.PREFIX)) {
            return Optional.empty();
        }
        return usableAuthorization(rawToken).map(authorization -> {
            Set<String> scopes = new LinkedHashSet<>(authorization.getAccessToken().getToken().getScopes());
            scopes.retainAll(ApiScopes.all());
            return new AuthenticatedToken(UUID.fromString(authorization.getId()), UUID.fromString(authorization.getPrincipalName()), scopes);
        });
    }

    /**
     * The authorization of an app's access token that may still be used: the token is in the store, active (neither
     * expired nor revoked), and the person who let the app in is still an active account. Used for /api and, through
     * the authorization server's introspector, for /userinfo (#603).
     */
    /** #1251 (U-243): whether the person behind any of an authorization's tokens is an active account. */
    boolean ownerActive(String rawToken) {
        OAuth2Authorization authorization = authorizations.findByToken(rawToken, null);
        if (authorization == null) {
            return false;
        }
        try {
            UUID userId = UUID.fromString(authorization.getPrincipalName());
            return users.findById(userId).map(u -> u.status() == UserStatus.ACTIVE).orElse(false);
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    Optional<OAuth2Authorization> usableAuthorization(String rawToken) {
        OAuth2Authorization authorization = authorizations.findByToken(rawToken, OAuth2TokenType.ACCESS_TOKEN);
        if (authorization == null) {
            return Optional.empty();
        }
        OAuth2Authorization.Token<OAuth2AccessToken> token = authorization.getAccessToken();
        if (token == null || !rawToken.equals(token.getToken().getTokenValue()) || !token.isActive()) {
            return Optional.empty();
        }
        UUID userId;
        try {
            userId = UUID.fromString(authorization.getPrincipalName());
        } catch (IllegalArgumentException e) {
            return Optional.empty();
        }
        if (users.findById(userId).map(u -> u.status() != UserStatus.ACTIVE).orElse(true)) {
            return Optional.empty();
        }
        return Optional.of(authorization);
    }
}
