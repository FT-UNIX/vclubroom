package pt.vclubroom.identity.infrastructure.security;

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

    private final DefaultOAuth2UserService delegate = new DefaultOAuth2UserService();
    private final FortyTwoProfileMapper mapper;
    private final UserProvisioningService provisioning;
    private final pt.vclubroom.identity.application.SignInMethodsService signInMethods;

    public FortyTwoOAuth2UserService(FortyTwoProfileMapper mapper, UserProvisioningService provisioning,
                                     pt.vclubroom.identity.application.SignInMethodsService signInMethods) {
        this.signInMethods = signInMethods;
        this.mapper = mapper;
        this.provisioning = provisioning;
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
            java.util.Optional<java.util.UUID> linking = FortyTwoLinkIntent.current();     // E37-S01: from Settings
            user = linking.isPresent() ? signInMethods.completeLink(linking.get(), profile) : provisioning.provisionFromFortyTwo(profile);
        } catch (ConflictException e) {
            String code = switch (e.code()) {                                              // #1363 (LG-1): the page says why
                case "LOGIN_TAKEN" -> LOGIN_TAKEN;
                case "FORTY_TWO_LINKED_ELSEWHERE" -> LINKED_ELSEWHERE;
                default -> "login_conflict";
            };
            throw new OAuth2AuthenticationException(new OAuth2Error(code), e.getMessage());
        }
        if (!user.active()) {
            throw new OAuth2AuthenticationException(new OAuth2Error(DISABLED), "This account is disabled.");
        }
        return new ClubroomOAuth2User(user.id(), user.login(), user.admin());
    }
}
