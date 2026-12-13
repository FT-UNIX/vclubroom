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
    SignInMethodChanged = (true, true),
    PasswordResetLink = (false, true),
    SignInLink = (false, true),
    AccessRestored = (true, true),
    AccountMerged = (true, true),
    ClubroomNameAssigned = (true, true),
    FtLoginShownAgain = (true, false),
    FtLoginHiddenByAdmin = (true, true),
    FtLoginShownByAdmin = (true, false),
    ProfilePictureRemoved = (true, true),
    TwoFactorLockouts = (true, true),
    ReportReceived = (true, false),
    ReportHandled = (true, false),
    FriendRequestReceived = (true, false),
    FriendRequestAccepted = (true, false),
    NewDirectMessage = (true, false),
    DirectMessageMention = (true, false),
    CommunityContentRemoved = (true, false),
    CommunityRulesUpdated = (true, false),
    GoalDueSoon = (true, false),
    EventHostChanged = (true, true),
    GroupInvited = (true, false),
    GroupRemoved = (true, false),
    FortyTwoAppRejected = (true, true),
    EmailConfirmationLink = (false, true),
    EmailAddressInUse = (false, true),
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
    Account,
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
    pub fn group(self) -> Group {
        let n = self.name();
        if n.starts_with("EVENT_") {
            Group::Events
        } else if n.starts_with("GOAL_") {
            Group::Goals
        } else if n == "NEW_DIRECT_MESSAGE"
            || n == "DIRECT_MESSAGE_MENTION"
            || n == "GROUP_INVITED"
            || n == "GROUP_REMOVED"
        {
            Group::Messages
        } else if n.starts_with("FRIEND_") || n.starts_with("COMMUNITY_") {
            Group::People
        } else if [
            "SUPPORT_",
            "ACCESS_TOKEN_",
            "TWO_FACTOR_",
            "SIGN_IN_",
            "PASSWORD_",
            "ACCESS_RESTORED",
            "CLUBROOM_NAME_",
            "FT_LOGIN_",
            "FORTY_TWO_APP_",
            "EMAIL_",
        ]
        .iter()
        .any(|p| n.starts_with(p))
            || n == "ACCOUNT_MERGED"
            || n == "PROFILE_PICTURE_REMOVED"
        {
            Group::Account
        } else {
            Group::Clubs
        }
    }

    /// A security alert, always sent in-app and by email: not in the form, and no stored choice turns it off.
    #[must_use]
    pub fn locked(self) -> bool {
        matches!(
            self,
            Self::TwoFactorReset
                | Self::SignInMethodChanged
                | Self::PasswordResetLink
                | Self::SignInLink
                | Self::AccessRestored
                | Self::AccountMerged
                | Self::EmailConfirmationLink
                | Self::EmailAddressInUse
        ) || self.admin()
    }

    /// #1363: about Clubroom itself, for its admins (the `FORTY_TWO_APP_` family, #1361's expiry notices too): locked,
    /// bell and email, never pushed, with an admin's email footer.
    #[must_use]
    pub fn admin(self) -> bool {
        self.name().starts_with("FORTY_TWO_APP_")
    }

    /// Emailed even while the person is Busy (owner decision, 2026-12-03).
    #[must_use]
    pub fn security(self) -> bool {
        let n = self.name();
        n.starts_with("TWO_FACTOR_") || n.starts_with("SIGN_IN_")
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
        !matches!(
            self,
            Self::PasswordResetLink
                | Self::SignInLink
                | Self::SupportTicketReceived
                | Self::FortyTwoAppRejected
                | Self::EmailConfirmationLink
                | Self::EmailAddressInUse
        )
    }

    /// Push when nobody chose otherwise (PU-3's "On by default"). Locked types push whatever was stored.
    #[must_use]
    pub const fn push_default(self) -> bool {
        matches!(
            self,
            Self::NewDirectMessage
                | Self::DirectMessageMention
                | Self::GroupInvited
                | Self::NewComment
                | Self::NewReply
                | Self::FriendRequestReceived
                | Self::EventReminder
                | Self::EventCancelled
                | Self::JoinRequestDecided
                | Self::JoinRequestReceived
                | Self::OwnershipInvitationReceived
                | Self::OwnershipChanged
                | Self::SupportTicketReplied
                | Self::SupportTicketUpdated
                | Self::SupportTicketClosed
                | Self::CommunityContentRemoved
                | Self::ProfilePictureRemoved
                | Self::SignInMethodChanged
                | Self::TwoFactorReset
                | Self::AccessRestored
                | Self::AccountMerged
                | Self::TwoFactorLockouts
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
        assert_eq!(t.group(), Group::Account);
        assert_eq!(Type::ALL.iter().filter(|t| t.admin()).count(), 1);
    }

    #[test]
    fn names_round_trip_as_java_s() {
        assert_eq!(Type::ALL.len(), 49);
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
        assert_eq!(Type::FtLoginShownAgain.group(), Group::Account);
        assert_eq!(Type::ReportHandled.group(), Group::Clubs);
        assert_eq!(Type::NewPost.group(), Group::Clubs);
        assert!(Type::PasswordResetLink.locked() && !Type::TwoFactorLockouts.locked());
        assert!(Type::TwoFactorLockouts.security() && Type::SignInLink.security() && !Type::AccountMerged.security());
        assert!(Type::SupportTicketReceived.support() && !Type::NewPost.support());
        assert_eq!(Type::SupportTicketReceived.defaults(), (false, true));
    }

    #[test]
    fn push_follows_pu_3() {
        let on = Type::ALL.iter().filter(|t| t.push_default()).count();
        let never: Vec<_> = Type::ALL.iter().filter(|t| !t.pushable()).collect();
        assert_eq!((on, never.len()), (22, 6)); // #1363's 42 app notice, #1338's two address notices
        assert!(never.iter().all(|t| !t.push_default()), "an email-only type is never on");
        assert!(Type::ALL.iter().filter(|t| t.locked() && t.pushable()).all(|t| t.push_default()), "locked ones push");
        assert!(!Type::NewDirectMessage.pushes_from_rows() && Type::NewComment.pushes_from_rows());
        assert!(!Type::NewPost.push_default() && !Type::GoalDueSoon.push_default());
    }
}
