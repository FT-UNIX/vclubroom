package pt.vclubroom.notification.application;

import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.event.EventListener;
import org.springframework.modulith.events.ApplicationModuleListener;
import org.springframework.stereotype.Component;
import pt.vclubroom.identity.api.UserDirectory;
import pt.vclubroom.identity.events.AccessTokenExpiring;
import pt.vclubroom.identity.events.AdminRightsChanged;
import pt.vclubroom.identity.events.TwoFactorLockedOutRepeatedly;
import pt.vclubroom.identity.events.TwoFactorReset;
import pt.vclubroom.notification.domain.NotificationType;
import pt.vclubroom.shared.web.AppLinks;

/**
 * Personal access tokens (E20-S02): a week before one expires, its owner is told, in the app and by email. A reset
 * second factor (E23-S03): the person is told at once, in case it wasn't them who asked.
 */
@Component
class IdentityNotificationListener {

    private final NotificationDispatcher dispatcher;
    private final UserDirectory users;
    private final DateTimeFormatter day;
    private final DateTimeFormatter when;                                  // Q396-1: "13 Dec at 14:05"

    /** Dates in the app's time zone, like the calendar's emails. */
    private final String rulesUrl;
    /** #1070 (LM-5): the disabled person's way to tell us, as a full address (they read it in an email). */
    private final String cantLogInUrl;

    IdentityNotificationListener(NotificationDispatcher dispatcher, UserDirectory users,
                                 @Value("${app.calendar.display-zone:Europe/Lisbon}") ZoneId zone,
                                 @Value("${app.public-url}") String publicUrl) {
        this.rulesUrl = publicUrl.replaceAll("/+$", "") + AppLinks.rules();
        this.cantLogInUrl = publicUrl.replaceAll("/+$", "") + AppLinks.cantLogIn();
        this.dispatcher = dispatcher;
        this.users = users;
        this.day = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.ENGLISH).withZone(zone);
        this.when = DateTimeFormatter.ofPattern("d MMM 'at' HH:mm", Locale.ENGLISH).withZone(zone);
        this.zoneNote = "Europe/Lisbon".equals(zone.getId()) ? " (Lisbon time)" : " (" + zone.getId() + " time)";
    }

    /** #1165 (AW-3): once per pause, in the design lead's words; never the address or place the tries came from. */
    @ApplicationModuleListener
    void on(pt.vclubroom.identity.events.LoginPaused e) {
        dispatcher.dispatch(new NotificationDraft(NotificationType.SIGN_IN_PAUSED, "Someone tried to log in to your account",
            "There were 10 wrong passwords for your account on " + when.format(e.at()) + zoneNote + ", so we paused "
                + "password logins for 15 minutes. If this was you, wait or reset your password. "
                + (e.twoFactorOn() ? "Two-factor login is on, so a password alone isn't enough."
                    : "If it wasn't, your account is still safe; turning on two-factor login in Settings › Account and security makes it safer."),
            AppLinks.securitySettings(), Map.of(), "SIGN_IN_PAUSED:" + e.userId() + ":"   // once a club day (the code review)
                + e.at().atZone(java.time.ZoneId.of("Europe/Lisbon")).minusHours(4).toLocalDate()),
            java.util.Set.of(e.userId()));
    }

    /** Q396-5: "13 Dec at 14:05 (Lisbon time)". */
    private final String zoneNote;

    @ApplicationModuleListener
    void on(AccessTokenExpiring e) {
        dispatcher.dispatch(new NotificationDraft(NotificationType.ACCESS_TOKEN_EXPIRING,
            "Your token “" + e.tokenName() + "” expires on " + day.format(e.expiresAt()),
            "Create a new one in Settings › Developer tokens before then, and put it in the scripts that use this one.",
            AppLinks.tokenSettings(), Map.of("tokenId", e.tokenId().toString()), "ACCESS_TOKEN_EXPIRING:" + e.tokenId()),
            Set.of(e.userId()));
    }

    @ApplicationModuleListener
    void on(TwoFactorReset e) {
        dispatcher.dispatch(new NotificationDraft(NotificationType.TWO_FACTOR_RESET,
            "Two-factor login was turned off on your account",                 // #1607 (IP-2)
            "A Clubroom admin reset it on " + day.format(e.at()) + ", after a request about a lost phone. "
                + "If this wasn't you, change your password and tell us. Turn it on again in Settings › Account and security.",
            AppLinks.securitySettings(), Map.of(), "TWO_FACTOR_RESET:" + e.userId() + ":" + e.at().toEpochMilli()),
            Set.of(e.userId()));
    }

    /**
     * #1399 (DE-1): what stopped working, and why. Raised only when something did. The parts with nothing in them are
     * left out, the sentences about them too.
     */
    @ApplicationModuleListener
    void on(pt.vclubroom.identity.events.AccessRemoved e) {
        dispatcher.dispatch(new NotificationDraft(NotificationType.ACCESS_REMOVED, "We removed your tokens and app access",
            accessRemovedBody(e.cause(), e.tokens(), e.apps(), e.calendarLinkRemoved()),
            e.tokens() > 0 ? AppLinks.tokenSettings()                          // #1607 (IP-1): the first part that went
                : !e.apps().isEmpty() ? AppLinks.connectedAppsSettings() : AppLinks.calendarSettings(),
            Map.of("cause", e.cause(), "calendarLinkRemoved", e.calendarLinkRemoved()),
            "ACCESS_REMOVED:" + e.userId() + ":" + e.at().toEpochMilli()), Set.of(e.userId()));
    }

    /**
     * #1399: what still works after a password change, in the order tokens, apps, calendar link; nothing kept, no line.
     * Without a calendar link, the line it always was.
     */
    static String keptLine(boolean tokens, boolean apps, boolean calendarLink) {
        if (calendarLink && !tokens && !apps) {
            return " Your calendar link still works. To stop it, get a new link in Settings › Calendar.";
        }
        // the design review of #1399: each part, and its place, only when it exists; apps live in Connected apps
        java.util.List<String> what = new java.util.ArrayList<>();
        java.util.List<String> where = new java.util.ArrayList<>();
        if (tokens) {
            what.add("personal tokens");
            where.add("Settings › Developer");
        }
        if (apps) {
            what.add("connected apps");
            where.add("Settings › Connected apps");
        }
        if (calendarLink) {
            what.add("calendar link");
            where.add("Settings › Calendar");
        }
        if (what.isEmpty()) {
            return "";
        }
        return " Your " + and(what) + " still work. Check them in " + and(where) + ".";
    }

    /** "a", "a and b", "a, b and c". */
    private static String and(java.util.List<String> parts) {
        return parts.size() == 1 ? parts.getFirst()
            : String.join(", ", parts.subList(0, parts.size() - 1)) + " and " + parts.getLast();
    }

    static String accessRemovedBody(String cause, int tokens, java.util.List<String> apps, boolean calendarLink) {
        String why = switch (cause) {
            case "RESET" -> "You reset your password";
            case "RESTORED" -> "An admin restored your account";
            case "ADMIN_RESET" -> "A Clubroom admin reset your password";           // DE-1 (design lead): plain fact
            case "LOGIN_LINK" -> "You logged in with a one-time login link";
            default -> "You changed your password";
        };
        java.util.List<String> parts = new java.util.ArrayList<>();
        if (tokens > 0) {
            parts.add(tokens == 1 ? "1 personal token" : tokens + " personal tokens");
        }
        if (!apps.isEmpty()) {
            parts.add(apps.size() == 1 ? apps.getFirst() + "'s access" : apps.size() + " apps' access");
        }
        if (calendarLink) {
            parts.add("your calendar link");                            // #1399: last in the list
        }
        String list = parts.size() <= 1 ? String.join("", parts)
            : String.join(", ", parts.subList(0, parts.size() - 1)) + " and " + parts.getLast();
        StringBuilder body = new StringBuilder(why).append(", so we removed ").append(list).append('.');
        if (tokens > 0) {
            body.append(" Make new tokens in Settings › Developer.");
        }
        if (!apps.isEmpty()) {
            body.append(" Apps will ask you to allow them again the next time you use them.");
        }
        if (calendarLink) {
            body.append(" Get a new calendar link in Settings › Calendar.");             // the design review of #1399
        }
        return body.append(" If this wasn't you, change your password and tell us.").toString();
    }

    /**
     * E37-S06: an admin restored access; with a sign-in link, the link goes by email separately. #1543: in the
     * publishing transaction (a plain listener), as for a reset link below: the event carries the link's token.
     */
    @EventListener
    void on(pt.vclubroom.identity.events.AccessRestored e) {
        // #1290 (LJ-1): "login", as everywhere the app says it
        String method = "SIGN_IN_LINK".equals(e.method()) ? "a one-time login link" : "a temporary password";
        if (e.token() != null) {
            dispatcher.dispatch(new NotificationDraft(NotificationType.SIGN_IN_LINK, "Your Clubroom login link",
                "An admin sent you this link to get back into your account. It works once, for 30 minutes.",
                pt.vclubroom.shared.web.AppLinks.signInLink(e.token()), Map.of(), "SIGN_IN_LINK:" + e.userId() + ":" + e.at().toEpochMilli()),
                Set.of(e.userId()));
        }
        dispatcher.dispatch(new NotificationDraft(NotificationType.ACCESS_RESTORED, "Your Clubroom access was restored",
            "An admin helped you get back into your account using " + method + ". If this wasn't you, change "
                + (e.hasPassword() ? "your password" : "your 42 password on the intra") + " and tell us.",   // #1317
            AppLinks.securitySettings(), Map.of("method", e.method()), "ACCESS_RESTORED:" + e.userId() + ":" + e.at().toEpochMilli()),
            Set.of(e.userId()));
    }

    /** E37-S04: both addresses hear about it; the closed account only by email (EmailDispatchJob lets this type through). */
    @ApplicationModuleListener
    void on(pt.vclubroom.identity.events.AccountMerged e) {
        String key = "ACCOUNT_MERGED:" + e.mergedId() + ":" + e.at().toEpochMilli();
        dispatcher.dispatch(new NotificationDraft(NotificationType.ACCOUNT_MERGED, "Your accounts were merged",
            "An admin merged your other account, " + e.mergedLogin() + ", into this one (" + e.keptLogin() + "). Its clubs, posts, "
                + "messages and friends are here now, and it can't be used any more. If this wasn't you, change your password and tell us.",
            AppLinks.securitySettings(), Map.of("mergedLogin", e.mergedLogin()), key), Set.of(e.keptId()));
        if (!e.tellClosed()) {
            return;
        }
        dispatcher.dispatch(new NotificationDraft(NotificationType.ACCOUNT_MERGED, "Your account was merged",
            "An admin merged this account, " + e.mergedLogin() + ", into your other account, " + e.keptLogin() + ". Log in as "
                + e.keptLogin() + " from now on: everything is there. If this wasn't you, change your password and tell us.",
            AppLinks.login(), Map.of("keptLogin", e.keptLogin()), key + ":closed"), Set.of(e.mergedId()));
    }

    /**
     * E37-S03: the reset link, by email only; never shown in the app. #1543: the event carries the link's token, so
     * it's handled in the publishing transaction (a plain listener: the notice and its outbox row commit with the
     * reset), not as a module listener, whose publication Modulith stores, token and all, in event_publication.
     */
    @EventListener
    void on(pt.vclubroom.identity.events.PasswordResetRequested e) {
        dispatcher.dispatch(new NotificationDraft(NotificationType.PASSWORD_RESET_LINK, "Reset your Clubroom password",
            "Someone asked to reset the password of your account. If it was you, open the link within 30 minutes. "
                + "If it wasn't, you can ignore this email: your password stays as it is.",
            AppLinks.resetPassword(e.token()), Map.of(), "PASSWORD_RESET_LINK:" + e.userId() + ":" + e.expiresAt().toEpochMilli()),
            Set.of(e.userId()));
    }

    /**
     * #1338 (AE-1): the link to confirm an address, by email only. In the publishing transaction (a plain listener), as
     * the reset and sign-in links (#1543): the event carries the link's token, never kept in event_publication.
     */
    @EventListener
    void on(pt.vclubroom.identity.events.EmailConfirmationRequested e) {
        dispatcher.dispatch(new NotificationDraft(NotificationType.EMAIL_CONFIRMATION_LINK, "Confirm your Clubroom email",
            "Open this link to confirm " + e.email() + " for your Clubroom account. It works once, for 24 hours. "
                + "If you didn't ask for this, ignore this email: nothing changes.",
            AppLinks.confirmEmail(e.token()), Map.of(), "EMAIL_CONFIRMATION_LINK:" + e.userId() + ":" + e.expiresAt().toEpochMilli()),
            Set.of(e.userId()));
    }

    /** #1338 (AE-2): someone tried to use this account's address; never says who, and they never learn it's taken. */
    @ApplicationModuleListener
    void on(pt.vclubroom.identity.events.EmailAddressInUse e) {
        dispatcher.dispatch(new NotificationDraft(NotificationType.EMAIL_ADDRESS_IN_USE, "Someone tried to use your email address",
            "Someone tried to use this address for a Clubroom account, but it already belongs to one. If that was you, "
                + "log in to that account, or ask an admin to merge them.",
            AppLinks.login(), Map.of(), "EMAIL_ADDRESS_IN_USE:" + e.ownerId() + ":" + e.at().toEpochMilli()),
            Set.of(e.ownerId()));
    }

    /** E37-S01: any change to how someone signs in, so a stranger's change never goes unnoticed. */
    @ApplicationModuleListener
    void on(pt.vclubroom.identity.events.SignInMethodChanged e) {
        String what = switch (e.change()) {
            case "FORTY_TWO_LINKED" -> "42 was linked to your account" + (e.ftLogin() == null ? "" : " (" + e.ftLogin() + ")");
            case "FORTY_TWO_UNLINKED" -> "42 was unlinked from your account";
            case "PASSWORD_SET" -> "A password was added to your account";
            case "PASSWORD_REMOVED" -> "The password was removed from your account";
            default -> "Your password was changed";
        };
        String kept = keptLine(e.tokensKept(), e.appsKept(), e.calendarLinkKept());
        dispatcher.dispatch(new NotificationDraft(NotificationType.SIGN_IN_METHOD_CHANGED, what,
            "This happened on " + day.format(e.at()) + "." + kept + " If this wasn't you, change your password and tell us.",
            AppLinks.securitySettings(), Map.of("change", e.change()), "SIGN_IN_METHOD_CHANGED:" + e.userId() + ":" + e.at().toEpochMilli()),
            Set.of(e.userId()));
    }

    /** #1188 (SD-2, DE-1): something sensitive done from a session, so a stranger's never goes unnoticed. */
    @ApplicationModuleListener
    void on(pt.vclubroom.identity.events.SecurityActionTaken e) {
        String what = switch (e.action()) {
            case "TOKEN_CREATED" -> "New token “" + e.name() + "” created";                       // Q396-2
            case "OTHER_DEVICES_LOGGED_OUT" -> "Your other devices were logged out";
            case "CALENDAR_FEED_RESET" -> "A new calendar feed link was made";
            default -> "Your account's security settings changed";
        };
        // Q396-4: undo the thing itself first, then the usual steps; the link goes where that undo is.
        String undo = switch (e.action()) {
            case "TOKEN_CREATED" -> "delete the token “" + e.name() + "” in Settings › Developer › Tokens, then log out other devices and change ";
            case "CALENDAR_FEED_RESET" -> "reset your calendar link in Settings › Calendar, then log out other devices and change ";
            default -> "go to Settings › Account and security, log out other devices, then change ";
        };
        String link = switch (e.action()) {
            case "TOKEN_CREATED" -> AppLinks.tokenSettings();                  // Your tokens
            case "CALENDAR_FEED_RESET" -> AppLinks.calendarSettings();
            default -> AppLinks.securitySettings();                            // Your sessions
        };
        dispatcher.dispatch(new NotificationDraft(NotificationType.SIGN_IN_METHOD_CHANGED, what,
            // Q396-1: the last sentence becomes "If it wasn't, use Wasn't me to secure your account." with #1322 (v1.6.0)
            "This happened on " + when.format(e.at()) + zoneNote + ". If this was you, nothing to do. If it wasn't you, " + undo
                + (e.hasPassword() ? "your password." : "your 42 password on the intra."),
            link,
            Map.of("change", e.action()), "SECURITY_ACTION:" + e.userId() + ":" + e.action() + ":" + e.at().toEpochMilli()),
            Set.of(e.userId()));
    }

    /** U-15: copy from the design lead. */
    @ApplicationModuleListener
    void on(pt.vclubroom.identity.events.ClubroomNameNotice e) {
        NotificationDraft draft = switch (e.kind()) {
            case "NAME_ASSIGNED" -> new NotificationDraft(NotificationType.CLUBROOM_NAME_ASSIGNED, "Your Clubroom name is @" + e.handle(),
                "Admins now hide 42 logins on profiles, so your profile shows @" + e.handle() + " instead of your 42 login. Your "
                    + "profile address changed to /u/" + e.handle() + ". You can pick another name or show your 42 login in Settings › Profile.",
                AppLinks.profileSettings(), Map.of("handle", e.handle()), "CLUBROOM_NAME_ASSIGNED:" + e.userId() + ":" + e.at().toEpochMilli());
            case "NAME_RECLAIMED" -> new NotificationDraft(NotificationType.CLUBROOM_NAME_ASSIGNED,   // FD-12
                "Your Clubroom name changed to @" + e.handle(),
                "@" + e.ftLogin() + " is a 42 student's login, so it went to them. Pick a new name for free.",
                AppLinks.profileSettings(), Map.of("handle", e.handle()), "CLUBROOM_NAME_ASSIGNED:" + e.userId() + ":" + e.at().toEpochMilli());
            case "NAME_KEPT_FOR_STUDENT" -> new NotificationDraft(NotificationType.CLUBROOM_NAME_ASSIGNED,   // #1172 (a)
                "Your Clubroom name changed to @" + e.handle(),
                "@" + e.ftLogin() + " is a 42 student's login, so it's kept for them. Pick a new name for free.",
                AppLinks.profileSettings(), Map.of("handle", e.handle()), "CLUBROOM_NAME_ASSIGNED:" + e.userId() + ":" + e.at().toEpochMilli());
            case "SHOWN_AGAIN" -> new NotificationDraft(NotificationType.FT_LOGIN_SHOWN_AGAIN, "Your 42 login shows on your profile again",
                "Admins now show 42 logins for everyone, so your profile shows " + e.ftLogin() + " again. Your Clubroom name stays @"
                    + e.handle() + ".",
                AppLinks.profile(e.handle()), Map.of(), "FT_LOGIN_SHOWN_AGAIN:" + e.userId() + ":" + e.at().toEpochMilli());
            case "HIDDEN_BY_ADMIN" -> new NotificationDraft(NotificationType.FT_LOGIN_HIDDEN_BY_ADMIN, "An admin hid your 42 login",
                "An admin hid your 42 login from your profile. Your profile shows @" + e.handle() + ".",
                AppLinks.profileSettings(), Map.of(), "FT_LOGIN_HIDDEN_BY_ADMIN:" + e.userId() + ":" + e.at().toEpochMilli());
            default -> new NotificationDraft(NotificationType.FT_LOGIN_SHOWN_BY_ADMIN, "Your 42 login shows again",
                "An admin made your 42 login visible on your profile again.",
                AppLinks.profile(e.handle()), Map.of(), "FT_LOGIN_SHOWN_BY_ADMIN:" + e.userId() + ":" + e.at().toEpochMilli());
        };
        dispatcher.dispatch(draft, Set.of(e.userId()));
    }

    /** E42-S02: the admin's reason is for admins; the person hears what happened and what they can do. */
    @ApplicationModuleListener
    void on(pt.vclubroom.identity.events.ProfilePictureRemovedByAdmin e) {
        dispatcher.dispatch(new NotificationDraft(NotificationType.PROFILE_PICTURE_REMOVED, "An admin removed your profile picture",
            "An admin removed your profile picture because it didn't follow the community rules. You can upload a different one "
                + "in Settings › Profile.\n\nCommunity rules: " + rulesUrl + "\n\n" + Recourse.LINE,             // plain text in the app and email: the full address
            AppLinks.profileSettings(), Map.of(), "PROFILE_PICTURE_REMOVED:" + e.userId() + ":" + e.at().toEpochMilli()), Set.of(e.userId()));
    }

    /**
     * R9A-10/11 (#1251): every other active admin hears of an admin change, in the bell and by email, with the reason;
     * not the one who made it, nor the one it's about. The link opens the audit log on that person.
     */
    @ApplicationModuleListener
    void on(AdminRightsChanged e) {
        String actor = users.findById(e.actorId())                                       // B1251-1: the people rule too
            .map(u -> u.displayName() != null && !u.displayName().isBlank() ? u.displayName() : "@" + u.login())
            .orElse("An admin");
        String person = users.findById(e.userId())                                       // AF-10: the people rule
            .map(u -> u.displayName() != null && !u.displayName().isBlank() ? u.displayName() : "@" + u.login())
            .orElse("Deleted account");
        String title = switch (e.change()) {                                             // AF-10: the sentence is the title
            case GRANTED -> actor + " made " + person + " an admin";
            case REMOVED -> actor + " removed " + person + "'s admin rights";
            case DISABLED -> actor + " disabled " + person + "'s account";
        };
        Set<java.util.UUID> others = new java.util.HashSet<>(users.adminIds());
        others.remove(e.actorId());
        others.remove(e.userId());
        dispatcher.dispatch(new NotificationDraft(NotificationType.ADMIN_RIGHTS_CHANGED, title,
            "Reason: “" + e.reason() + "”", AppLinks.adminAudit(e.userId()),
            Map.of("userId", e.userId().toString(), "change", e.change().name()),
            "ADMIN_RIGHTS_CHANGED:" + e.change() + ":" + e.userId() + ":" + e.at().toEpochMilli()), others);
    }

    /** #1070 (LM-5, app-gaps.md): by email only, since they can't log in; never the admin's own reason. */
    @ApplicationModuleListener
    void on(pt.vclubroom.identity.events.AccountDisabled e) {
        dispatcher.dispatch(new NotificationDraft(NotificationType.ACCOUNT_DISABLED, "Your Clubroom account is disabled",
            "You can't log in to Clubroom for now. Your personal tokens and the apps you allowed are paused too. If you think "
                + "this is a mistake, tell us: " + cantLogInUrl, AppLinks.cantLogIn(),
            Map.of(), "ACCOUNT_DISABLED:" + e.userId() + ":" + e.at().toEpochMilli()), Set.of(e.userId()));
    }

    /** #376: someone may be guessing an account's codes with its password in hand; admins look (and can disable it). */
    @ApplicationModuleListener
    void on(TwoFactorLockedOutRepeatedly e) {
        String who = users.findById(e.userId()).map(u -> u.displayName() + " (@" + u.login() + ")").orElse("An account");
        dispatcher.dispatch(new NotificationDraft(NotificationType.TWO_FACTOR_LOCKOUTS,
            "Repeated wrong two-factor codes",
            who + "'s code checks locked " + e.lockouts() + " times in a day: someone may be guessing codes with the "
                + "password. Check with them, and disable the account in Admin › People if needed.",
            AppLinks.adminPerson(e.userId()), Map.of("userId", e.userId().toString()),
            "TWO_FACTOR_LOCKOUTS:" + e.userId() + ":" + day.format(e.at())), Set.copyOf(users.adminIds()));
    }
}
