package pt.vclubroom.identity.api;

import java.util.UUID;

/** Public, non-sensitive view of a user, safe to show to any logged-in user. */
/**
 * Someone, as others see them. login: their Clubroom name (U-15: the handle, which is what /u/ and mentions use);
 * fortyTwoLogin: only when it shows on their profile.
 */
public record UserSummary(UUID id, String login, String displayName, String avatarUrl, AccountLabel label, String fortyTwoLogin,
                          boolean deleted) {   // #1226: a "Deleted account" placeholder (DMs say so in place of the composer)

    public UserSummary(UUID id, String login, String displayName, String avatarUrl, AccountLabel label, String fortyTwoLogin) {
        this(id, login, displayName, avatarUrl, label, fortyTwoLogin, false);
    }

    public UserSummary(UUID id, String login, String displayName, String avatarUrl) {
        this(id, login, displayName, avatarUrl, null, null);
    }

    public UserSummary(UUID id, String login, String displayName, String avatarUrl, AccountLabel label) {
        this(id, login, displayName, avatarUrl, label, null);
    }
}
