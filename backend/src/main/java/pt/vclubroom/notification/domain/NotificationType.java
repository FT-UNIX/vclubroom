package pt.vclubroom.notification.domain;

/** Every kind of notification, with its defaults (R-15): in-app on for all, email for what matters most. */
public enum NotificationType {
    CLUB_CREATION_SUBMITTED(true, false),
    CLUB_APPROVED(true, true),
    CLUB_REJECTED(true, true),
    CLUB_ARCHIVED(true, true),
    CLUB_REVIVAL_REQUESTED(true, false),
    CLUB_REVIVED(true, true),
    CLUB_RESTORED(true, true),                  // #1206 (CM2-7): an archived club you're in is open again
    CLUB_ARCHIVED_CLOSED(true, true),           // #1206 (R6D-7): an archival closed your join request or co-owner invitation
    JOIN_REQUEST_RECEIVED(true, false),
    JOIN_REQUEST_DECIDED(true, true),
    OWNERSHIP_INVITATION_RECEIVED(true, true),
    OWNERSHIP_CHANGED(true, false),
    NEW_POST(true, false),
    NEW_COMMENT(true, false),
    NEW_REPLY(true, false),
    EVENT_SCHEDULED(true, false),
    EVENT_UPDATED(true, false),
    EVENT_CANCELLED(true, true),
    EVENT_REMINDER(true, true),
    SUPPORT_TICKET_RECEIVED(false, true),       // E17: about your own tickets, in support emails (EmailDispatchJob)
    SUPPORT_TICKET_REPLIED(true, true),
    SUPPORT_TICKET_UPDATED(true, false),
    SUPPORT_TICKET_CLOSED(true, true),
    ACCESS_TOKEN_EXPIRING(true, true),          // E20: a personal access token expires within a week
    TWO_FACTOR_RESET(true, true),               // E23: an administrator reset your second factor (not in the form)
    SIGN_IN_PAUSED(true, true),                 // #1165 (AW-3): ten wrong passwords paused password logins
    SIGN_IN_METHOD_CHANGED(true, true),         // E37-S01: 42 linked or unlinked, a password set, changed or removed
    PASSWORD_RESET_LINK(false, true),           // E37-S03: the "Forgot password?" link, by email only
    SIGN_IN_LINK(false, true),                  // E37-S06: an admin's one-time sign-in link, by email only
    ACCESS_RESTORED(true, true),                // E37-S06: an admin restored your access
    ACCESS_REMOVED(true, true),                 // #1399 (DE-1): a reset, a restore or your choice removed your tokens and app access
    ADMIN_PASSWORD_RESET(true, true),           // #1880 (AR-1): an admin reset your password (Rust sends it; rows readable here)
    ACCOUNT_MERGED(true, true),                 // E37-S04: an admin merged another account of yours into this one
    CLUBROOM_NAME_ASSIGNED(true, true),         // U-15: 42 logins were hidden, so your Clubroom name was made up
    FT_LOGIN_SHOWN_AGAIN(true, false),          // U-15: 42 logins show for everyone again
    FT_LOGIN_HIDDEN_BY_ADMIN(true, true),       // U-15: an admin hid your 42 login
    FT_LOGIN_SHOWN_BY_ADMIN(true, true),        // U-15: an admin made your 42 login visible again (locked: emailed, #407)
    PROFILE_PICTURE_REMOVED(true, true),        // E42-S02: an admin removed your profile picture after a report
    TWO_FACTOR_LOCKOUTS(true, true),            // #376, admins: an account's code checks locked 3 times in a day
    ADMIN_RIGHTS_CHANGED(true, true),                  // R9A-10/11, admins: another admin made, removed, disabled or reset an admin
    REPORT_RECEIVED(true, false),               // E25: a report for the club's moderators, or for admins
    REPORT_HANDLED(true, false),                // E25: a report you made was handled
    REPORT_DISMISSED(true, false),              // #1330 (AC-9): a report you made was closed with no rule broken (Rust sends it)
    REPORT_WAITING(true, true),                 // #1125 (NT-6), admins: a report nobody acted on for 2 hours (Rust sends it)
    FRIEND_REQUEST_RECEIVED(true, false),       // E26: someone asks to be your friend
    FRIEND_REQUEST_ACCEPTED(true, false),       // E26: someone accepted your friend request
    NEW_DIRECT_MESSAGE(true, false),            // E27: once per conversation until read; never quotes the message
    DIRECT_MESSAGE_MENTION(true, false),        // E38-S03: someone mentioned you in a group conversation (mutable on its own)
    COMMUNITY_CONTENT_REMOVED(true, false),     // E32-S03: a moderator removed your community post or message
    COMMUNITY_CONTENT_RESTORED(true, false),    // #1080 (MO-14): an admin restored it (posts by Rust, room messages here)
    COMMUNITY_RULES_UPDATED(true, false),       // E42-S10: an admin published new community rules and told everyone
    COMMUNITY_REPLY(true, false),               // #1096 (CO-2): someone replied to or quoted your Community post (sent by Rust)
    COMMUNITY_REPOST(false, false),             // #1096: someone reposted it (off until chosen; sent by Rust)
    GOAL_DUE_SOON(true, false),                 // E36-S02: an item of a goal you joined is due tomorrow
    EVENT_HOST_CHANGED(true, true),             // #1215 (MO-4): you now host an event its host can't (sent by Rust)
    GROUP_INVITED(true, false),                 // #1203 (PF-2): someone asks you back into a group you left
    GROUP_REMOVED(true, false),                 // #1203: whoever started a group removed you (never says who)
    CLUB_MEMBERSHIP_REMOVED(true, true),                 // #1142, #1185: you were removed from a club (locked; bell and email, no push)
    FORTY_TWO_APP_REJECTED(true, true),         // #1363, admins: 42 refuses Clubroom's app (its secret); locked, never pushed
    CALENDAR_LINK_CHANGED(true, false),         // R9V-6: a calendar link an app might have made was replaced (#1246)
    EMAIL_CONFIRMATION_LINK(false, true),       // #1338 (AE-1): the link to confirm an address, by email only
    EMAIL_ADDRESS_IN_USE(false, true),          // #1338 (AE-2): someone tried to use your address, by email only
    INVITE_LINK_TURNED_OFF(true, true),         // #1486 (PT-29): Clubroom turned a club's invite link off to be safe (sent by Rust)
    CLUB_ROLES_CHANGED(true, false),            // #1070 (LM-4): roles given or taken in a club; bell and push, not locked
    ACCOUNT_DISABLED(false, true);              // #1070 (LM-5): your account was disabled: by email only, they can't log in; locked

    private final boolean defaultInApp;
    private final boolean defaultEmail;

    NotificationType(boolean defaultInApp, boolean defaultEmail) {
        this.defaultInApp = defaultInApp;
        this.defaultEmail = defaultEmail;
    }

    public boolean defaultInApp() { return defaultInApp; }
    public boolean defaultEmail() { return defaultEmail; }

    /** The areas of the preferences form (E34-S05, #1328's NT-9), each switched on or off at once. */
    public enum Group { CLUBS, EVENTS, MESSAGES, GOALS, PEOPLE, BADGES, MODERATION, ACCOUNT, ADMIN }

    /** #1328 (NT-9): which area a type belongs to, named per type like the Rust service's, so none lands in Clubs by default. */
    public Group group() {
        return switch (this) {
            case NEW_POST, NEW_COMMENT, NEW_REPLY, JOIN_REQUEST_RECEIVED, JOIN_REQUEST_DECIDED, OWNERSHIP_INVITATION_RECEIVED,
                 OWNERSHIP_CHANGED, CLUB_APPROVED, CLUB_REJECTED, CLUB_ARCHIVED, CLUB_REVIVED, CLUB_MEMBERSHIP_REMOVED, CLUB_RESTORED,
                 CLUB_ARCHIVED_CLOSED, CLUB_ROLES_CHANGED, INVITE_LINK_TURNED_OFF -> Group.CLUBS;
            case EVENT_SCHEDULED, EVENT_UPDATED, EVENT_CANCELLED, EVENT_REMINDER, EVENT_HOST_CHANGED -> Group.EVENTS;
            case NEW_DIRECT_MESSAGE, DIRECT_MESSAGE_MENTION, GROUP_INVITED, GROUP_REMOVED -> Group.MESSAGES;
            case GOAL_DUE_SOON -> Group.GOALS;
            case FRIEND_REQUEST_RECEIVED, FRIEND_REQUEST_ACCEPTED, COMMUNITY_RULES_UPDATED, COMMUNITY_REPLY, COMMUNITY_REPOST ->
                Group.PEOPLE;
            case REPORT_RECEIVED, REPORT_HANDLED, COMMUNITY_CONTENT_REMOVED, COMMUNITY_CONTENT_RESTORED, REPORT_DISMISSED ->
                Group.MODERATION;   // NS-1
            case CLUB_CREATION_SUBMITTED, CLUB_REVIVAL_REQUESTED, TWO_FACTOR_LOCKOUTS,
                 FORTY_TWO_APP_REJECTED, ADMIN_RIGHTS_CHANGED, REPORT_WAITING -> Group.ADMIN;   // #1363: about Clubroom itself; R9A-10/11
            default -> Group.ACCOUNT;      // support, tokens, sign-in and profile notices
        };
    }

    /**
     * Always sent in-app and by email: not in the form, and no switch or stored choice turns it off. Security alerts,
     * an ownership offer, and SM-6's admin actions on your account (#1328).
     */
    public boolean locked() { return this == TWO_FACTOR_RESET || this == SIGN_IN_METHOD_CHANGED || this == SIGN_IN_PAUSED || this == PASSWORD_RESET_LINK
        || this == SIGN_IN_LINK || this == ACCESS_RESTORED || this == ACCESS_REMOVED || this == ADMIN_PASSWORD_RESET || this == ACCOUNT_MERGED || this == CLUB_MEMBERSHIP_REMOVED
        || this == ACCOUNT_DISABLED
        || this == OWNERSHIP_INVITATION_RECEIVED || this == PROFILE_PICTURE_REMOVED || this == FT_LOGIN_HIDDEN_BY_ADMIN
        || this == FT_LOGIN_SHOWN_BY_ADMIN || this == CLUBROOM_NAME_ASSIGNED
        || this == EMAIL_CONFIRMATION_LINK || this == EMAIL_ADDRESS_IN_USE || admin(); }

    /** #1363: about Clubroom itself, for its admins (the FORTY_TWO_APP_ family, #1361's expiry notices too). */
    public boolean admin() { return name().startsWith("FORTY_TWO_APP_"); }

    /**
     * Whether Busy holds it back (focus-and-catch-up FC-3, #1178's R4D-14), as the Rust dispatcher decides: through are
     * security notices and the locked types, what answers your own request (a join request decided, a club you asked
     * for rejected), a Help &amp; feedback reply and the confirmation of a request just sent.
     */
    public boolean heldByBusy() {
        boolean answersYou = this == JOIN_REQUEST_DECIDED || this == CLUB_REJECTED || this == SUPPORT_TICKET_REPLIED
            || this == SUPPORT_TICKET_RECEIVED;
        return !answersYou && !security() && !locked();
    }

    /** Security alerts: emailed even while the person is Busy (owner decision, 2026-12-03). */
    public boolean security() {
        return name().startsWith("TWO_FACTOR_") || name().startsWith("SIGN_IN_") || this == ACCESS_REMOVED
            || this == ADMIN_PASSWORD_RESET;
    }

    /** About one of your support tickets: sent as a support email, from its own address (E17-S03). */
    public boolean support() { return name().startsWith("SUPPORT_"); }
}
