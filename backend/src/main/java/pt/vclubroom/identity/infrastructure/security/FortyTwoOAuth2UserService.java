package pt.vclubroom.identity.infrastructure.security;

import java.time.Clock;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.oauth2.client.userinfo.DefaultOAuth2UserService;
import org.springframework.security.oauth2.client.userinfo.OAuth2UserRequest;
import org.springframework.security.oauth2.client.userinfo.OAuth2UserService;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.security.oauth2.core.OAuth2Error;
import org.springframework.security.oauth2.core.user.OAuth2User;
import org.springframework.stereotype.Component;
import pt.vclubroom.identity.application.ProvisionedUser;
import pt.vclubroom.identity.application.UserProvisioningService;
import pt.vclubroom.identity.domain.FortyTwoProfile;
import pt.vclubroom.shared.error.ConflictException;

/**
 * Plugged into oauth2Login().userInfoEndpoint().userService(...) in SecurityConfig.
 * Calls 42's /v2/me (through the default service), then provisions our own user.
 */
@Component
public class FortyTwoOAuth2UserService implements OAuth2UserService<OAuth2UserRequest, OAuth2User> {

    private final OAuth2UserService<OAuth2UserRequest, OAuth2User> delegate;
    private final FortyTwoProfileMapper mapper;
    private final UserProvisioningService provisioning;
    private final pt.vclubroom.identity.application.SignInMethodsService signInMethods;
    private final Clock clock;

    @Autowired
    public FortyTwoOAuth2UserService(FortyTwoProfileMapper mapper, UserProvisioningService provisioning,
                                     pt.vclubroom.identity.application.SignInMethodsService signInMethods, Clock clock) {
        this(new DefaultOAuth2UserService(), mapper, provisioning, signInMethods, clock);
    }

    /** With another way of reading 42's /v2/me: for tests. */
    FortyTwoOAuth2UserService(OAuth2UserService<OAuth2UserRequest, OAuth2User> delegate, FortyTwoProfileMapper mapper,
                              UserProvisioningService provisioning,
                              pt.vclubroom.identity.application.SignInMethodsService signInMethods, Clock clock) {
        this.delegate = delegate;
        this.signInMethods = signInMethods;
        this.mapper = mapper;
        this.provisioning = provisioning;
        this.clock = clock;
    }

    static final String DISABLED = "account_disabled";
    static final String LOGIN_TAKEN = "login_taken";
    static final String LINKED_ELSEWHERE = "linked_elsewhere";

    @Override
    public OAuth2User loadUser(OAuth2UserRequest request) throws OAuth2AuthenticationException {
        OAuth2User raw = delegate.loadUser(request);
        FortyTwoProfile profile = mapper.map(raw.getAttributes());
        ProvisionedUser user;
        try {
            // E37-S01: a link from Settings. #1414: while one is going, this never signs anyone in; an expired one fails.
            java.util.Optional<FortyTwoLinkIntent.Pending> linking = FortyTwoLinkIntent.current(clock.instant());
            if (linking.isPresent() && linking.get().expired()) {
                throw new OAuth2AuthenticationException(new OAuth2Error("link_expired"),
                    "Linking 42 took more than five minutes. Start again from Settings.");
            }
            if (linking.isPresent()) {
                user = signInMethods.completeLink(linking.get().userId(), profile);
                FortyTwoLinkIntent.markLinked();
            } else {
                user = provisioning.provisionFromFortyTwo(profile);
            }
        } catch (ConflictException e) {
            String code = switch (e.code()) {                                              // #1363 (LG-1): the page says why
                case "LOGIN_TAKEN" -> LOGIN_TAKEN;
                case "FORTY_TWO_LINKED_ELSEWHERE" -> LINKED_ELSEWHERE;
                default -> "login_conflict";
            };
            throw new OAuth2AuthenticationException(new OAuth2Error(code), e.getMessage());
        } catch (pt.vclubroom.shared.error.ForbiddenException e) {
            if (!"ERASED_WHILE_DISABLED".equals(e.code())) {
                throw e;
            }
            throw new OAuth2AuthenticationException(new OAuth2Error(DISABLED), e.getMessage());   // #1226 (U-205 A)
        }
        if (!user.active()) {
            throw new OAuth2AuthenticationException(new OAuth2Error(DISABLED), "This account is disabled.");
        }
        return new ClubroomOAuth2User(user.id(), user.login(), user.admin());
    }
}
