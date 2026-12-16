package pt.vclubroom.shared.web;

import java.util.UUID;

/**
 * Every page of the web app that the backend links to: in notifications and emails, feeds, reports and redirects.
 * Build links here, never as string literals elsewhere: AppLinksTests checks each one against the route patterns in
 * frontend/src/app/app-links.txt, and the frontend's own test checks those patterns against its router, so a moved
 * page breaks a test instead of a link (#470).
 */
public final class AppLinks {

    private AppLinks() { }

    public static String home() { return "/"; }

    public static String login() { return "/login"; }
    /** #1070 (LM-5): Can't log in, with "Something else" picked (the disabled person's way to tell us). */
    public static String cantLogIn() { return "/cant-log-in?reason=OTHER"; }

    public static String secondFactor() { return "/login/two-factor"; }

    /** #1338 (AE-1): the page that confirms an email address. */
    public static String confirmEmail(String token) { return "/confirm-email?token=" + token; }
    /** #1221: the page that asks "Log in as @rui?" before an admin's sign-in link is used. */
    public static String signInLink(String token) { return "/sign-in-link?token=" + token; }

    public static String resetPassword(String token) { return "/reset-password?token=" + token; }


    public static String oauthConsent() { return "/oauth/consent"; }

    /** DV-39 (#1026): Clubroom's page for a login request that can't go back to its app (unknown app or address). */
    public static String oauthError(String what) { return "/oauth/error?what=" + what; }

    public static String post(UUID postId) { return "/posts/" + postId; }
    /** #981 (NM-1): the post, opened at this comment. */
    public static String comment(UUID postId, UUID commentId) { return post(postId) + "?comment=" + commentId; }

    public static String event(UUID eventId) { return "/events/" + eventId; }

    /** A club's home, for its members. */
    public static String club(String slug) { return "/c/" + slug; }

    /** #1290 (OF-1): a club's Settings › Invite links. */
    public static String clubInviteLinks(String slug) { return "/c/" + slug + "/settings/invites"; }

    /** A club's public page, for everyone else. */
    public static String clubPublicPage(String slug) { return "/clubs/" + slug + "/about"; }

    public static String clubJoinRequests(String slug) { return "/c/" + slug + "/settings/requests"; }

    /** #1070 (UXM-138): Join requests with this request's card in view and focused. */
    public static String clubJoinRequest(String slug, java.util.UUID requestId) {
        return clubJoinRequests(slug) + "?request=" + requestId;
    }

    /** #1070 (UXM-138): Club settings › Ownership. */
    public static String clubOwnership(String slug) { return "/c/" + slug + "/settings/ownership"; }

    /** #1070 (UXM-138): a club just approved, with "Set up your club" (notifications-cold.md:58). */
    public static String clubSetup(String slug) { return "/c/" + slug + "?setup=1"; }

    public static String clubReports(String slug) { return "/c/" + slug + "/settings/reports"; }

    public static String clubGoal(String slug, UUID goalId) { return "/c/" + slug + "/goals/" + goalId; }

    public static String clubs() { return "/clubs"; }

    public static String newClub() { return "/clubs/new"; }

    /** An invite link's start, before its token (also for hiding the token, #1486 SI-3). */
    public static final String INVITE_PREFIX = "/invite/";

    public static String invite(String token) { return INVITE_PREFIX + token; }

    /** A person's profile, by their Clubroom name (U-15). */
    public static String profile(String handle) { return "/u/" + handle; }

    public static String conversation(UUID conversationId) { return "/messages/" + conversationId; }

    /** The messages list, where invitations back into groups wait (#1203). */
    public static String messages() { return "/messages"; }

    /** #1203: a group invitation, answered on the Messages page. */
    public static String groupInvite(java.util.UUID inviteId) { return "/messages?invite=" + inviteId; }

    public static String supportTicket(long number) { return "/support/" + number; }

    public static String community() { return "/community"; }

    public static String communityReports() { return "/community/reports"; }

    public static String communityThread(UUID rootPostId) { return "/community/posts/" + rootPostId; }

    /** #1080 (MO-14): a room in the Community, opened at one of its messages. */
    public static String communityRoomMessage(String roomSlug, String messageId) {
        return "/community?room=" + roomSlug + "&message=" + messageId;
    }

    public static String adminApprovals() { return "/admin/approvals"; }

    public static String adminRevivals() { return "/admin/revivals"; }

    public static String adminReports() { return "/admin/reports"; }

    public static String adminPerson(UUID userId) { return "/admin/people/" + userId; }

    /** #1363 (AC-15): Admin › Settings › 42 app, its "Next 42 secret" field focused. */
    public static String adminFortyTwoApp() { return "/admin/settings#forty-two-app"; }
    /** The audit log, on what was done to this person (R9A-10/11). */
    public static String adminAudit(UUID userId) { return "/admin/audit?person=" + userId; }

    public static String profileSettings() { return "/settings/profile"; }

    /** E59-S04: friend requests live on People now, not in Settings. */
    public static String friendRequests() { return "/people/requests"; }

    public static String notificationSettings() { return "/settings/notifications"; }

    /** E42-S09: the community rules, public. */
    public static String rules() { return "/rules"; }

    public static String securitySettings() { return "/settings/security"; }

    public static String tokenSettings() { return "/settings/developer#tokens"; }

    public static String calendarSettings() { return "/settings/calendar"; }
    /** #1607 (IP-1): Settings › Connected apps. */
    public static String connectedAppsSettings() { return "/settings/apps"; }
}
