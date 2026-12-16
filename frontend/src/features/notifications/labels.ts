/**
 * What each type is about, in the words of the person receiving it. Types not listed read as their own name. Keyed by
 * name, so a label can land before its type does (GOAL_DUE_SOON comes with E36-S02).
 */
export const LABELS: Record<string, { label: string; adminOnly?: boolean } | undefined> = {
  CLUB_APPROVED: { label: "A club I asked for is approved" },
  CLUB_REJECTED: { label: "A club I asked for isn't approved" },
  CLUB_ARCHIVED: { label: "A club I'm in is archived" },
  CLUB_REVIVED: { label: "A club I was in is revived" },
  CLUB_RESTORED: { label: "A club I'm in opens again" },
  CLUB_ARCHIVED_CLOSED: { label: "My request or invitation closes because a club is archived" },
  INVITE_LINK_TURNED_OFF: { label: "Clubroom turns off one of my club's invite links" },   // U-323 (#650): a leaked link
  CLUB_SETTINGS_CHANGED: { label: "Someone else changes the settings of a club I manage" },
  CLUB_CREATION_SUBMITTED: { label: "Someone asks for a new club", adminOnly: true },
  CLUB_REVIVAL_REQUESTED: { label: "Someone asks to revive a club", adminOnly: true },
  JOIN_REQUEST_RECEIVED: { label: "Someone asks to join a club I approve requests for" },
  JOIN_REQUEST_DECIDED: { label: "My request to join is answered" },
  OWNERSHIP_INVITATION_RECEIVED: { label: "I'm invited to co-own a club" },
  OWNERSHIP_CHANGED: { label: "I become, or stop being, an owner" },
  NEW_POST: { label: "New posts in my clubs" },
  NEW_COMMENT: { label: "Comments on my posts" },
  NEW_REPLY: { label: "Replies to my comments" },
  REPORT_RECEIVED: { label: "A report comes in for a club I moderate (or for admins)" },
  REPORT_HANDLED: { label: "A report I made is dealt with" },
  REPORT_DISMISSED: { label: "A report I made is closed with no action" },   // #598 F3b
  EVENT_SCHEDULED: { label: "New events in my clubs" },
  EVENT_UPDATED: { label: "An event I answered changes" },
  EVENT_CANCELLED: { label: "An event I answered is cancelled" },
  EVENT_REMINDER: { label: "Reminders before events I'm going to" },
  EVENT_HOST_CHANGED: { label: "I'm made the host of an event" },
  NEW_DIRECT_MESSAGE: { label: "Someone sends me a direct message" },
  DIRECT_MESSAGE_MENTION: { label: "Someone mentions me in a group conversation" },
  GROUP_INVITED: { label: "Someone invites me back into a group I left" },
  GROUP_REMOVED: { label: "Someone removes me from a group" },
  FRIEND_REQUEST_RECEIVED: { label: "Someone sends me a friend request" },
  FRIEND_REQUEST_ACCEPTED: { label: "Someone accepts my friend request" },
  COMMUNITY_CONTENT_REMOVED: { label: "A moderator removes my post or message" },
  COMMUNITY_REPLY: { label: "Someone replies to or quotes my Community post" },   // #1096 (CG-1, UXW-90)
  COMMUNITY_REPOST: { label: "Someone reposts my Community post" },
  COMMUNITY_RULES_UPDATED: { label: "The Community rules change" },
  PROFILE_PICTURE_REMOVED: { label: "An admin removes my profile picture" },
  GOAL_DUE_SOON: { label: "Something in a goal I joined is due today" },
  GOAL_ENDED: { label: "A goal I joined ends" },                     // #1391 (GO-2): "Robot 30 ended. See how it went."
  GOAL_STARTED: { label: "A goal starts in one of my clubs" },
  SUPPORT_TICKET_RECEIVED: { label: "A request I sent is received" },
  SUPPORT_TICKET_REPLIED: { label: "The team answers my request" },
  SUPPORT_TICKET_UPDATED: { label: "My request changes status" },
  SUPPORT_TICKET_CLOSED: { label: "My request is closed" },
  ACCESS_TOKEN_EXPIRING: { label: "One of my tokens expires within a week" },
  TWO_FACTOR_LOCKOUTS: { label: "An account's two-factor codes keep failing", adminOnly: true },
  FORTY_TWO_APP_REJECTED: { label: "42 stops accepting Clubroom's app (Log in with 42 fails)", adminOnly: true },
  ADMIN_RIGHTS_CHANGED: { label: "An admin's rights change", adminOnly: true },        // #1251: told to the other admins
  REPORT_WAITING: { label: "A report is still waiting after 2 hours", adminOnly: true },   // #598 F3b
  // #1149 (NT-6): every type has its own words, never its code
  CLUBROOM_NAME_ASSIGNED: { label: "I get a Clubroom name" },
  FT_LOGIN_HIDDEN_BY_ADMIN: { label: "An admin hides my 42 login" },
  FT_LOGIN_SHOWN_AGAIN: { label: "My 42 login shows again" },
  FT_LOGIN_SHOWN_BY_ADMIN: { label: "An admin shows my 42 login again" },
  TWO_FACTOR_RESET: { label: "An admin resets my two-factor login" },
  ADMIN_PASSWORD_RESET: { label: "An admin resets my password" },     // #1880: locked, so never shown; the guard wants words
  SIGN_IN_METHOD_CHANGED: { label: "My login methods change" },
  CALENDAR_LINK_CHANGED: { label: "My calendar link changes" },   // R9V-6 (#1246): Clubroom replaced a link an app might have made
  SIGN_IN_PAUSED: { label: "Password logins to my account are paused after wrong tries" },
  PASSWORD_RESET_LINK: { label: "I ask to reset my password" },
  SIGN_IN_LINK: { label: "An admin sends me a login link" },
  EMAIL_CONFIRMATION_LINK: { label: "I add or change my email address" },   // #1338 (AE-1)
  EMAIL_ADDRESS_IN_USE: { label: "Someone tries to use my email address for another account" },   // #1338 (AE-2)
  ACCESS_RESTORED: { label: "I get back into my account" },
  ACCOUNT_MERGED: { label: "Two of my accounts become one" },
  ACCESS_REMOVED: { label: "My tokens and app access are removed after a password reset or a restore" },   // #1399
  // coming with #1001, #1080 and #1149's withdrawn invitations
  CLUB_MEMBERSHIP_REMOVED: { label: "I'm removed from a club" },
  CLUB_ROLES_CHANGED: { label: "My roles in a club change" },
  ACCOUNT_DISABLED: { label: "My account is disabled" },
  COMMUNITY_CONTENT_RESTORED: { label: "A moderator restores my post or message" },
  OWNERSHIP_INVITATION_WITHDRAWN: { label: "My invitation to co-own a club is withdrawn" },
  // #1190
  CHAT_MENTION: { label: "Someone mentions me in a club chat" },
  OWNERSHIP_INVITATION_EXPIRED: { label: "An invitation to co-own a club ends" },
};
