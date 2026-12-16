//! Every kind of notification, with its defaults (R-15): in-app on for nearly all, email for what matters most. Java's
//! `NotificationType`; the names are stored in the rows and sent to the app as they are.

use serde::{Deserialize, Serialize};

macro_rules! types {
    ($($name:ident = ($in_app:literal, $email:literal),)*) => {
        /// A notification's kind (Java's `NotificationType`).
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
        #[serde(rename_all = "SCREAMING_SNAKE_CASE")]
        #[allow(clippy::upper_case_acronyms)]
        pub enum Type {
            $($name,)*
        }

        impl Type {
            /// Every type, in Java's order: the preferences form lists them so.
            pub const ALL: &[Self] = &[$(Self::$name,)*];

            /// In-app and email when nobody chose otherwise.
            #[must_use]
            pub const fn defaults(self) -> (bool, bool) {
                match self {
                    $(Self::$name => ($in_app, $email),)*
                }
            }
        }
    };
}

types! {
    ClubCreationSubmitted = (true, false),
    ClubApproved = (true, true),
    ClubRejected = (true, true),
    ClubArchived = (true, true),
    ClubRevivalRequested = (true, false),
    ClubRevived = (true, true),
    ClubRestored = (true, true),
    ClubArchivedClosed = (true, true),
    JoinRequestReceived = (true, false),
    JoinRequestDecided = (true, true),
    OwnershipInvitationReceived = (true, true),
    OwnershipChanged = (true, false),
    NewPost = (true, false),
    NewComment = (true, false),
    NewReply = (true, false),
    EventScheduled = (true, false),
    EventUpdated = (true, false),
    EventCancelled = (true, true),
    EventReminder = (true, true),
    SupportTicketReceived = (false, true),
    SupportTicketReplied = (true, true),
    SupportTicketUpdated = (true, false),
    SupportTicketClosed = (true, true),
    AccessTokenExpiring = (true, true),
    TwoFactorReset = (true, true),
    SignInPaused = (true, true),
    SignInMethodChanged = (true, true),
    PasswordResetLink = (false, true),
    SignInLink = (false, true),
    AccessRestored = (true, true),
    // #1399 (DE-1): a reset, a restore or your choice removed your tokens and app access.
    AccessRemoved = (true, true),
    // #1880 (AR-1): an admin reset your password: on every reset, with what went (replacing ACCESS_REMOVED for it)
    AdminPasswordReset = (true, true),
    AccountMerged = (true, true),
    ClubroomNameAssigned = (true, true),
    FtLoginShownAgain = (true, false),
    FtLoginHiddenByAdmin = (true, true),
    FtLoginShownByAdmin = (true, true),
    ProfilePictureRemoved = (true, true),
    TwoFactorLockouts = (true, true),
    // R9A-10/11: another admin made, removed, disabled or reset an admin (Java sends it).
    AdminRightsChanged = (true, true),
    ReportReceived = (true, false),
    ReportHandled = (true, false),
    // #1330 (AC-9): a report you made was closed with no rule broken (REPORT_HANDLED: action was taken).
    ReportDismissed = (true, false),
    // #1125 (NT-6): admins: a club's or the Community's report nobody acted on for 2 hours (bell and email).
    ReportWaiting = (true, true),
    FriendRequestReceived = (true, false),
    FriendRequestAccepted = (true, false),
    NewDirectMessage = (true, false),
    DirectMessageMention = (true, false),
    CommunityContentRemoved = (true, false),
    // #1080 (MO-14): an admin restored my removed Community post or room message (never quoting it)
    CommunityContentRestored = (true, false),
    CommunityRulesUpdated = (true, false),
    // #1096 (CO-2, CG-1): someone replied to or quoted my Community post (one switch); someone reposted it (off)
    CommunityReply = (true, false),
    CommunityRepost = (false, false),
    GoalDueSoon = (true, false),
    EventHostChanged = (true, true),
    GroupInvited = (true, false),
    GroupRemoved = (true, false),
    ClubMembershipRemoved = (true, true),
    FortyTwoAppRejected = (true, true),
    CalendarLinkChanged = (true, false), // R9V-6 (#1246): a calendar link an app might have made was replaced
    // #1338 (AE-1, AE-2): an address's confirmation link, and someone trying to use your address: by email only
    EmailConfirmationLink = (false, true),
    EmailAddressInUse = (false, true),
    InviteLinkTurnedOff = (true, true), // #1486 (PT-29): Clubroom turned a club's invite link off to be safe; never pushed
    ClubRolesChanged = (true, false), // #1070 (LM-4): roles given or taken in a club; bell and push, not locked
    AccountDisabled = (false, true), // #1070 (LM-5): by email only, they can't log in; locked
}

/// The areas of the preferences form (E34-S05), each switched on or off at once.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Group {
    Clubs,
    Events,
    Messages,
    Goals,
    People,
    /// Hidden until a badge type exists (E83).
    Badges,
    /// Reports to review (moderators only) and what happened to yours (everyone).
    Moderation,
    Account,
    /// Platform admins only.
    Admin,
}

impl Group {
    /// Java's enum constant, as a path segment names it (exactly: Spring's converter is case-sensitive).
    #[must_use]
    pub fn parse(name: &str) -> Option<Self> {
        serde_json::from_value(serde_json::Value::String(name.to_owned())).ok()
    }
}

impl Type {
    /// The name stored in the rows and sent to the app.
    #[must_use]
    pub fn name(self) -> String {
        serde_json::to_value(self).ok().and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_default()
    }

    /// A stored name; None for one this build doesn't know.
    #[must_use]
    pub fn parse(name: &str) -> Option<Self> {
        serde_json::from_value(serde_json::Value::String(name.to_owned())).ok()
    }

    /// Which area a type belongs to, by its name, as Java decides it.
    #[must_use]
    pub const fn group(self) -> Group {
        // #1328 (NT-9): named per type, so a new type doesn't compile until it has a group.
        match self {
            Self::NewPost
            | Self::NewComment
            | Self::NewReply
            | Self::JoinRequestReceived
            | Self::JoinRequestDecided
            | Self::OwnershipInvitationReceived
            | Self::OwnershipChanged
            | Self::ClubApproved
            | Self::ClubRejected
            | Self::ClubArchived
            | Self::ClubRevived
            | Self::ClubMembershipRemoved
            | Self::ClubRestored
            | Self::ClubArchivedClosed
            | Self::InviteLinkTurnedOff
            | Self::ClubRolesChanged => Group::Clubs,
            Self::EventScheduled
            | Self::EventUpdated
            | Self::EventCancelled
            | Self::EventReminder
            | Self::EventHostChanged => Group::Events,
            Self::NewDirectMessage | Self::DirectMessageMention | Self::GroupInvited | Self::GroupRemoved => {
                Group::Messages
            }
            Self::GoalDueSoon => Group::Goals,
            Self::FriendRequestReceived
            | Self::FriendRequestAccepted
            | Self::CommunityRulesUpdated
            | Self::CommunityReply
            | Self::CommunityRepost => Group::People, // UXW-90: Community kinds sit under People
            // NS-1: what moderators did to my content is Moderation's.
            Self::ReportReceived
            | Self::ReportHandled
            | Self::CommunityContentRemoved
            | Self::CommunityContentRestored
            | Self::ReportDismissed => Group::Moderation,
            Self::SupportTicketReceived
            | Self::SupportTicketReplied
            | Self::SupportTicketUpdated
            | Self::SupportTicketClosed
            | Self::AccessTokenExpiring
            | Self::TwoFactorReset
            | Self::SignInMethodChanged
            | Self::SignInPaused
            | Self::PasswordResetLink
            | Self::SignInLink
            | Self::AccessRestored
            | Self::AccessRemoved
            | Self::AdminPasswordReset
            | Self::AccountMerged
            | Self::ClubroomNameAssigned
            | Self::FtLoginShownAgain
            | Self::FtLoginHiddenByAdmin
            | Self::FtLoginShownByAdmin
            | Self::ProfilePictureRemoved
            | Self::CalendarLinkChanged
            | Self::EmailConfirmationLink
            | Self::EmailAddressInUse
            | Self::AccountDisabled => Group::Account,
            // #1363: the 42 app notice is about Clubroom itself, for its admins (and locked, so never in the form).
            Self::ClubCreationSubmitted
            | Self::ClubRevivalRequested
            | Self::TwoFactorLockouts
            | Self::FortyTwoAppRejected
            | Self::AdminRightsChanged
            | Self::ReportWaiting => Group::Admin,
        }
    }

    /// #1328: whether this person gets the type's row in the form. Admin rows are admins' only; reports to review are
    /// for people who moderate (the outcome of their own report is everyone's).
    #[must_use]
    pub const fn shown_to(self, admin: bool, moderator: bool) -> bool {
        match self {
            // F407-2: admins get every report too (ReportNotificationListener), so they must be able to turn them off.
            Self::ReportReceived => moderator || admin,
            _ => !matches!(self.group(), Group::Admin) || admin,
        }
    }

    /// A security alert, always sent in-app and by email: not in the form, and no stored choice turns it off.
    #[must_use]
    pub fn locked(self) -> bool {
        matches!(
            self,
            Self::TwoFactorReset
                | Self::SignInMethodChanged
                | Self::SignInPaused
                | Self::PasswordResetLink
                | Self::SignInLink
                | Self::AccessRestored
                | Self::AccessRemoved
                | Self::AdminPasswordReset
                | Self::AccountMerged
                // #1328: an ownership offer, and SM-6's admin actions on your account, always reach you.
                | Self::OwnershipInvitationReceived
                | Self::ProfilePictureRemoved
                | Self::FtLoginHiddenByAdmin
                | Self::FtLoginShownByAdmin
                | Self::ClubroomNameAssigned
                | Self::ClubMembershipRemoved
                | Self::EmailConfirmationLink // #1338: never in the form
                | Self::EmailAddressInUse
                | Self::AccountDisabled
        ) || self.admin()
    }

    /// #1363: about Clubroom itself, for its admins (the `FORTY_TWO_APP_` family, #1361's expiry notices too): locked,
    /// bell and email, never pushed, with an admin's email footer.
    #[must_use]
    pub fn admin(self) -> bool {
        self.name().starts_with("FORTY_TWO_APP_")
    }

    /// Locked, so always in the bell and by email, but never pushed (#407): not urgent, and one admin switch would
    /// reach hundreds of phones at once.
    #[must_use]
    pub const fn quiet(self) -> bool {
        matches!(self, Self::FtLoginHiddenByAdmin | Self::FtLoginShownByAdmin | Self::ClubroomNameAssigned)
    }

    /// Emailed even while the person is Busy (owner decision, 2026-12-03).
    #[must_use]
    pub fn security(self) -> bool {
        let n = self.name();
        n.starts_with("TWO_FACTOR_")
            || n.starts_with("SIGN_IN_")
            || matches!(self, Self::AccessRemoved | Self::AdminPasswordReset)
    }

    /// #1543: its link holds a secret (a login or reset token): cleared once the email went or stopped, and its
    /// outbox row isn't kept.
    #[must_use]
    pub const fn carries_secret(self) -> bool {
        matches!(self, Self::PasswordResetLink | Self::SignInLink | Self::EmailConfirmationLink) // #1338: its link too
    }

    /// Told to an account that isn't active, in the bell and by email: what's about the account itself. Its accounts
    /// were merged (E37-S04), it was disabled (#1070, LM-5), or an admin reset its password (#1880: disable, reset and
    /// enable again must leave a trace).
    #[must_use]
    pub const fn told_while_closed(self) -> bool {
        matches!(self, Self::AccountMerged | Self::AccountDisabled | Self::AdminPasswordReset)
    }

    /// About one of your support tickets: sent as a support email, from its own address (E17-S03).
    #[must_use]
    pub fn support(self) -> bool {
        self.name().starts_with("SUPPORT_")
    }

    /// Whether it may push at all (push.md PU-3): never the email-only types (a link to sign in or reset a password,
    /// and the confirmation of a ticket you just sent).
    #[must_use]
    pub const fn pushable(self) -> bool {
        // #1142: a club removal is locked (bell and email) but never pushed: the lock screen shows no such news.
        !matches!(
            self,
            Self::PasswordResetLink
                | Self::SignInLink
                | Self::SupportTicketReceived
                | Self::ClubMembershipRemoved
                | Self::FortyTwoAppRejected
                | Self::EmailConfirmationLink // #1338: by email only
                | Self::AdminPasswordReset // #1880 (AR-1): bell and email, never pushed
                | Self::EmailAddressInUse
                | Self::InviteLinkTurnedOff // #1486: the bell and email only
                | Self::AccountDisabled // #1070: by email only
        )
    }

    /// #541: whether its push body is Clubroom's own words and names only, nothing anyone wrote (push.md: content
    /// goes, names stay). It stays on the lock screen with "Show message text in push" off; every other body is
    /// replaced then, or dropped (`hidden::drops_body`).
    #[must_use]
    pub const fn body_is_ours(self) -> bool {
        matches!(
            self,
            Self::AccessTokenExpiring
                | Self::TwoFactorReset
                | Self::TwoFactorLockouts
                | Self::SignInMethodChanged
                | Self::AccessRestored
                | Self::AccountMerged
                | Self::ClubroomNameAssigned
                | Self::FtLoginShownAgain
                | Self::FtLoginHiddenByAdmin
                | Self::FtLoginShownByAdmin
                | Self::ProfilePictureRemoved
        )
    }

    /// Push when nobody chose otherwise (PU-3's "On by default"). Locked types push whatever was stored.
    #[must_use]
    pub const fn push_default(self) -> bool {
        matches!(
            self,
            // NT-7 (#1125): reports are grouped per thing and round, so their push turns on with the grouping; #1743:
            // so does the 2 h escalation to admins (one per round), held back by Busy like any other
            Self::ReportReceived
                | Self::ReportWaiting
                | Self::NewDirectMessage
                | Self::DirectMessageMention
                | Self::GroupInvited
                | Self::GroupRemoved
                | Self::NewComment
                | Self::NewReply
                | Self::CommunityReply
                | Self::FriendRequestReceived
                | Self::EventReminder
                | Self::EventCancelled
                | Self::EventHostChanged
                | Self::JoinRequestDecided
                | Self::JoinRequestReceived
                | Self::OwnershipInvitationReceived
                | Self::OwnershipChanged
                | Self::SupportTicketReplied
                | Self::SupportTicketUpdated
                | Self::SupportTicketClosed
                | Self::CommunityContentRemoved
                | Self::CommunityContentRestored
                | Self::ProfilePictureRemoved
                | Self::SignInMethodChanged
                | Self::SignInPaused
                | Self::TwoFactorReset
                | Self::AccessRestored
                | Self::AccessRemoved
                | Self::AccountMerged
                | Self::TwoFactorLockouts
                | Self::AdminRightsChanged
                | Self::ClubRolesChanged // #1070 (notifications-cold.md:128): push, in Clubs
        )
    }

    /// Whether its notification rows push. Messages push from the message events instead (PU-7, #711, with E61-S09),
    /// one per conversation; until then they don't push at all, rather than only the first unread one.
    #[must_use]
    pub const fn pushes_from_rows(self) -> bool {
        self.pushable() && !matches!(self, Self::NewDirectMessage | Self::DirectMessageMention)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// #1363: the admin family is locked (bell and email), in no form, and never pushes.
    #[test]
    fn the_42_app_notice_is_an_admins_locked_email_that_never_pushes() {
        let t = Type::FortyTwoAppRejected;
        assert_eq!(t.name(), "FORTY_TWO_APP_REJECTED");
        assert!(t.admin() && t.locked() && !t.pushable() && !t.pushes_from_rows() && !t.push_default());
        assert_eq!(t.group(), Group::Admin);
        assert_eq!(Type::ALL.iter().filter(|t| t.admin()).count(), 1);
    }

    #[test]
    fn names_round_trip_as_java_s() {
        assert_eq!(Type::ALL.len(), 65);
        for t in Type::ALL {
            assert_eq!(Type::parse(&t.name()), Some(*t));
        }
        assert_eq!(Type::FtLoginHiddenByAdmin.name(), "FT_LOGIN_HIDDEN_BY_ADMIN");
        assert_eq!(Type::ClubroomNameAssigned.name(), "CLUBROOM_NAME_ASSIGNED");
        assert_eq!(Type::parse("NO_SUCH_TYPE"), None);
        assert_eq!(Group::parse("EVENTS"), Some(Group::Events));
        assert_eq!(Group::parse("events"), None);
    }

    #[test]
    fn groups_and_flags_as_java_decides_them() {
        assert_eq!(Type::EventReminder.group(), Group::Events);
        assert_eq!(Type::GoalDueSoon.group(), Group::Goals);
        assert_eq!(Type::DirectMessageMention.group(), Group::Messages);
        assert_eq!(Type::GroupInvited.group(), Group::Messages);
        assert_eq!(Type::GroupRemoved.group(), Group::Messages);
        assert_eq!(Type::CommunityRulesUpdated.group(), Group::People);
        assert_eq!(Type::AccountMerged.group(), Group::Account);
        // #1399: a security notice, always sent, emailed even while Busy.
        assert_eq!(Type::AccessRemoved.group(), Group::Account);
        assert!(Type::AccessRemoved.locked() && Type::AccessRemoved.security() && Type::AccessRemoved.push_default());
        // #1880: an admin's reset: locked, emailed even while Busy, in the bell, never pushed
        let reset = Type::AdminPasswordReset;
        assert_eq!(reset.name(), "ADMIN_PASSWORD_RESET");
        assert_eq!(reset.group(), Group::Account);
        assert!(reset.locked() && reset.security() && !reset.pushable());
        // and a disabled account hears of it (the code review on #1880)
        assert!(reset.told_while_closed() && Type::AccountDisabled.told_while_closed());
        assert!(!Type::AccessRemoved.told_while_closed() && !Type::ClubApproved.told_while_closed());
        assert_eq!(Type::FtLoginShownAgain.group(), Group::Account);
        assert_eq!(Type::ReportHandled.group(), Group::Moderation);
        assert_eq!(Type::CalendarLinkChanged.group(), Group::Account);
        assert_eq!(Type::CommunityContentRemoved.group(), Group::Moderation);
        assert!(Type::CommunityContentRemoved.shown_to(false, false), "everyone can have content removed");
        assert_eq!(Type::ReportDismissed.group(), Group::Moderation);
        assert_eq!(Type::ReportWaiting.group(), Group::Admin);
        assert!(Type::ReportWaiting.shown_to(true, false) && !Type::ReportWaiting.shown_to(false, true));
        assert!(!Type::ReportWaiting.locked() && Type::ReportWaiting.push_default()); // #1743
        assert_eq!(Type::TwoFactorLockouts.group(), Group::Admin);
        assert_eq!(Type::AdminRightsChanged.name(), "ADMIN_RIGHTS_CHANGED");
        assert!(Type::AdminRightsChanged.shown_to(true, false) && !Type::AdminRightsChanged.shown_to(false, true));
        assert!(!Type::TwoFactorLockouts.shown_to(false, true) && Type::TwoFactorLockouts.shown_to(true, false));
        assert!(Type::ReportReceived.shown_to(true, false) && Type::ReportReceived.shown_to(false, true));
        assert!(!Type::ReportReceived.shown_to(false, false));
        assert!(Type::ReportHandled.shown_to(false, false) && Type::NewPost.shown_to(false, false));
        assert_eq!(Type::NewPost.group(), Group::Clubs);
        // NS-1, #1206: the archive's notices are the club's.
        assert_eq!(Type::ClubRestored.group(), Group::Clubs);
        assert_eq!(Type::ClubArchivedClosed.group(), Group::Clubs);
        assert_eq!(Type::ClubArchivedClosed.name(), "CLUB_ARCHIVED_CLOSED");
        assert!(Type::PasswordResetLink.locked() && !Type::TwoFactorLockouts.locked());
        assert!(Type::TwoFactorLockouts.security() && Type::SignInLink.security() && !Type::AccountMerged.security());
        assert!(Type::SupportTicketReceived.support() && !Type::NewPost.support());
        assert_eq!(Type::SupportTicketReceived.defaults(), (false, true));
    }

    /// SM-6 (#1328): admin actions on your account and an ownership offer always reach you, and so does a disabled
    /// account's notice (#1070, LM-5). A role change isn't locked (notifications-cold.md:128).
    #[test]
    fn what_must_reach_you_is_locked() {
        for name in [
            "OWNERSHIP_INVITATION_RECEIVED",
            "PROFILE_PICTURE_REMOVED",
            "FT_LOGIN_HIDDEN_BY_ADMIN",
            "FT_LOGIN_SHOWN_BY_ADMIN",
            "CLUBROOM_NAME_ASSIGNED",
            "ACCOUNT_DISABLED",
        ] {
            assert!(Type::parse(name).is_some_and(Type::locked), "{name} must be locked");
        }
        assert!(!Type::ClubRolesChanged.locked() && Type::ClubRolesChanged.defaults() == (true, false));
    }

    #[test]
    fn push_follows_pu_3() {
        let on = Type::ALL.iter().filter(|t| t.push_default()).count();
        let never: Vec<_> = Type::ALL.iter().filter(|t| !t.pushable()).collect();
        assert_eq!((on, never.len()), (32, 10)); // NT-7 grouped reports, #1743 their escalation, #1096 replies, #1080 restores, #1165 sign-in paused, #1399 access
        // removed, R9A-10/11 admin changes and #1070 role changes push; #1142 club removal, #1363 42 app, #1070 a disabled
        // account, #1338 two address notices, #1486 an invite link turned off, #1880 an admin's reset: never pushed
        assert!(never.iter().all(|t| !t.push_default()), "an email-only type is never on");
        let loud = |t: &&Type| t.locked() && t.pushable() && !t.quiet();
        assert!(Type::ALL.iter().filter(loud).all(|t| t.push_default()), "locked ones push");
        assert!(
            Type::ALL.iter().filter(|t| t.quiet()).all(|t| t.locked() && !t.push_default()),
            "quiet ones are locked, unpushed"
        );
        assert!(
            Type::ALL.iter().filter(|t| t.locked()).all(|t| t.defaults().1),
            "#407: locked ones are always emailed"
        );
        assert!(!Type::NewDirectMessage.pushes_from_rows() && Type::NewComment.pushes_from_rows());
        assert!(!Type::NewPost.push_default() && !Type::GoalDueSoon.push_default());
    }
}
