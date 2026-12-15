import type { RouteObject } from "react-router";
import { createBrowserRouter, Navigate, Outlet, useSearchParams } from "react-router";
import { RequireAdmin, RequireAuth } from "@/features/auth";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { ErrorPage } from "./ErrorPage";
import { AppLayout } from "./layouts/AppLayout";
import { NotFoundPage } from "./NotFoundPage";

/**
 * Every route of 08-frontend §4. Exported separately so tests can mount it in a memory router. Each page is loaded
 * lazily from its feature's pages.ts, which only this file imports: pages load with their route, never with the shell
 * that imports the features' index.ts (E21-S01-T2).
 */
export const routes: RouteObject[] = [
  {
    element: <AppLayout />,
    errorElement: <ErrorPage />,          // the layout itself failed
    HydrateFallback: FullPageSpinner,     // shown while lazy routes load on the first page view
    children: [
      {
        errorElement: <ErrorPage />,      // a page failed: the top bar stays
        children: [
          // Public
          // Members get their Home, visitors the landing page (E34-S03)
          { index: true, lazy: () => import("@/features/home/pages").then((m) => ({ Component: m.IndexPage })) },
          { path: "clubs", lazy: () => import("@/features/discovery/pages").then((m) => ({ Component: m.ClubDirectoryPage })) },
          { path: "clubs/:slug/about", lazy: () => import("@/features/discovery/pages").then((m) => ({ Component: m.PublicClubProfilePage })) },
          { path: "login", lazy: () => import("@/features/auth/pages").then((m) => ({ Component: m.LoginPage })) },
          { path: "login/two-factor", lazy: () => import("@/features/auth/pages").then((m) => ({ Component: m.SecondFactorPage })) },
          { path: "forgot-password", lazy: () => import("@/features/auth/pages").then((m) => ({ Component: m.ForgotPasswordPage })) },
          { path: "reset-password", lazy: () => import("@/features/auth/pages").then((m) => ({ Component: m.ResetPasswordPage })) },
          { path: "cant-log-in", lazy: () => import("@/features/auth/pages").then((m) => ({ Component: m.CantLogInPage })) },
          { path: "confirm-email", lazy: () => import("@/features/auth/pages").then((m) => ({ Component: m.ConfirmEmailPage })) },   // #1338
          { path: "oauth/error", lazy: () => import("@/features/developer/pages").then((m) => ({ Component: m.OAuthErrorPage })) },    // DV-39
          { path: "sign-in-link", lazy: () => import("@/features/auth/pages").then((m) => ({ Component: m.SignInLinkPage })) },   // #1221
          { path: "status", lazy: () => import("@/features/platform/pages").then((m) => ({ Component: m.StatusPage })) },
          { path: "whats-new", lazy: () => import("@/features/platform/pages").then((m) => ({ Component: m.WhatsNewPage })) },   // #1562
          { path: "changelog", lazy: () => import("@/features/platform/pages").then((m) => ({ Component: m.ChangelogRedirect })) },
          { path: "rules", lazy: () => import("@/features/platform/pages").then((m) => ({ Component: m.RulesPage })) },     // E42-S09
          { path: "privacy", lazy: () => import("@/features/platform/pages").then((m) => ({ Component: m.PrivacyPage })) }, // #1593
          // #1368 (AD-17): the API reference, readable logged out; /developers leads to it until #643's docs home
          { path: "developers", element: <Navigate to="/developers/api" replace /> },
          { path: "developers/api", lazy: () => import("@/features/developer/pages").then((m) => ({ Component: m.ApiReferencePage })) },
          // #1128: public, so a visitor sees the club before logging in
          { path: "invite/:token", lazy: () => import("@/features/membership/pages").then((m) => ({ Component: m.InviteLinkPage })) },

          // Logged-in users
          {
            element: <RequireAuth><Outlet /></RequireAuth>,
            children: [
              { path: "clubs/new", lazy: () => import("@/features/clubs/pages").then((m) => ({ Component: m.CreateClubPage })) },
              {
                path: "c/:slug",
                lazy: () => import("@/features/clubs/pages").then((m) => ({ Component: m.ClubLayout })),
                children: [
                  { index: true, lazy: () => import("@/features/clubs/pages").then((m) => ({ Component: m.ClubHome })) },
                  { path: "channels", lazy: () => import("@/features/clubs/pages").then((m) => ({ Component: m.ClubChannelsPage })) },
                  { path: "about", lazy: () => import("@/features/clubs/pages").then((m) => ({ Component: m.ClubAboutPage })) },
                  { path: "s/:spaceSlug/:channelSlug", lazy: () => import("@/features/spaces/pages").then((m) => ({ Component: m.ChannelPage })) },
                  { path: "events", lazy: () => import("@/features/calendar/pages").then((m) => ({ Component: m.ClubEventsPage })) },
                  { path: "goals", lazy: () => import("@/features/goals/pages").then((m) => ({ Component: m.ClubGoalsPage })) },
                  { path: "goals/:goalId", lazy: () => import("@/features/goals/pages").then((m) => ({ Component: m.GoalPage })) },
                  { path: "members", lazy: () => import("@/features/membership/pages").then((m) => ({ Component: m.MembersPage })) },
                  { path: "history", lazy: () => import("@/features/history/pages").then((m) => ({ Component: m.ClubHistoryPage })) },
                  {
                    path: "settings",
                    lazy: () => import("@/features/clubs/pages").then((m) => ({ Component: m.ClubSettingsLayout })),
                    children: [
                      { index: true, lazy: () => import("@/features/clubs/pages").then((m) => ({ Component: m.ClubSettingsIndex })) },
                      { path: "profile", lazy: () => import("@/features/clubs/pages").then((m) => ({ Component: m.ClubSettingsProfile })) },
                      { path: "requests", lazy: () => import("@/features/membership/pages").then((m) => ({ Component: m.JoinRequestsPage })) },
                      { path: "invites", lazy: () => import("@/features/membership/pages").then((m) => ({ Component: m.InviteLinksPage })) },
                      { path: "blocked", lazy: () => import("@/features/membership/pages").then((m) => ({ Component: m.BlockedMembersPage })) },
                      { path: "roles", lazy: () => import("@/features/membership/pages").then((m) => ({ Component: m.RolesEditor })) },
                      { path: "groups", lazy: () => import("@/features/groups/pages").then((m) => ({ Component: m.GroupsSettings })) },
                      { path: "spaces", lazy: () => import("@/features/spaces/pages").then((m) => ({ Component: m.SpaceSettings })) },
                      { path: "emoji", lazy: () => import("@/features/emoji/pages").then((m) => ({ Component: m.ClubEmojiSettings })) },
                      { path: "ownership", lazy: () => import("@/features/membership/pages").then((m) => ({ Component: m.OwnershipPanel })) },
                      { path: "reports", lazy: () => import("@/features/reports/pages").then((m) => ({ Component: m.ClubReportsPage })) },
                    ],
                  },
                ],
              },
              { path: "community/reports", lazy: () => import("@/features/reports/pages").then((m) => ({ Component: m.CommunityReportsPage })) },
              { path: "community/posts/:postId", lazy: () => import("@/features/community/pages").then((m) => ({ Component: m.CommunityThreadPage })) },
              // Feed became the For you part of Home, and its Community tab a main tab (U-07): old links still land right
              { path: "feed", element: <FeedRedirect /> },
              { path: "community", lazy: () => import("@/features/home/pages").then((m) => ({ Component: m.CommunityPage })) },
              {
                // E58-S06: two panes from 1024 px, the list and the open conversation
                path: "messages",
                lazy: () => import("@/features/conversations/pages").then((m) => ({ Component: m.MessagesPage })),
                children: [
                  { index: true, lazy: () => import("@/features/conversations/pages").then((m) => ({ Component: m.PickConversation })) },
                  { path: ":id", lazy: () => import("@/features/conversations/pages").then((m) => ({ Component: m.ConversationPage })) },
                ],
              },
              // E59-S01: friends and requests, out of Settings; tabs are /people and /people/requests
              { path: "people/:tab?", lazy: () => import("@/features/people/pages").then((m) => ({ Component: m.PeoplePage })) },
              { path: "u/:login", lazy: () => import("@/features/profiles/pages").then((m) => ({ Component: m.ProfilePage })) },
              { path: "u/:login/followers", lazy: () => import("@/features/profiles/pages").then((m) => ({ Component: m.FollowersPage })) },   // E42-S07
              { path: "u/:login/following", lazy: () => import("@/features/profiles/pages").then((m) => ({ Component: m.FollowingPage })) },
              { path: "posts/:postId", lazy: () => import("@/features/forum/pages").then((m) => ({ Component: m.PostRedirectPage })) },
              { path: "events/:eventId", lazy: () => import("@/features/calendar/pages").then((m) => ({ Component: m.EventPage })) },
              { path: "calendar", lazy: () => import("@/features/calendar/pages").then((m) => ({ Component: m.CampusCalendarPage })) },
              { path: "notifications", lazy: () => import("@/features/notifications/pages").then((m) => ({ Component: m.NotificationsPage })) },
              {
                path: "settings",
                lazy: () => import("./settings").then((m) => ({ Component: m.SettingsLayout })),
                children: [
                  { index: true, lazy: () => import("./settings").then((m) => ({ Component: m.SettingsIndex })) },
                  { path: "profile", lazy: () => import("./settings").then((m) => ({ Component: m.ProfileSettings })) },
                  { path: "privacy", lazy: () => import("./settings").then((m) => ({ Component: m.PrivacySettings })) },
                  { path: "notifications", lazy: () => import("./settings").then((m) => ({ Component: m.NotificationSettings })) },
                  { path: "appearance", lazy: () => import("./settings").then((m) => ({ Component: m.AppearanceSettings })) },
                  { path: "security", lazy: () => import("./settings").then((m) => ({ Component: m.SecuritySettings })) },
                  { path: "calendar", lazy: () => import("./settings").then((m) => ({ Component: m.CalendarSettings })) },
                  { path: "apps", lazy: () => import("./settings").then((m) => ({ Component: m.ConnectedAppsSettings })) },
                  { path: "developer", lazy: () => import("./settings").then((m) => ({ Component: m.DeveloperSettings })) },
                ],
              },
              { path: "oauth/consent", lazy: () => import("@/features/developer/pages").then((m) => ({ Component: m.ConsentPage })) },
              { path: "support", lazy: () => import("@/features/support/pages").then((m) => ({ Component: m.SupportPage })) },
              { path: "support/new", lazy: () => import("@/features/support/pages").then((m) => ({ Component: m.NewTicketPage })) },
              { path: "support/:number", lazy: () => import("@/features/support/pages").then((m) => ({ Component: m.TicketPage })) },
            ],
          },

          // Admins: the whole console (layout + pages) is one lazily loaded chunk of the admin feature
          {
            path: "admin",
            element: <RequireAdmin><Outlet /></RequireAdmin>,
            children: [
              {
                lazy: () => import("@/features/admin/pages").then((m) => ({ Component: m.AdminLayout })),
                children: [
                  { index: true, lazy: () => import("@/features/admin/pages").then((m) => ({ Component: m.OverviewPage })) },
                  { path: "approvals", lazy: () => import("@/features/admin/pages").then((m) => ({ Component: m.ApprovalQueuePage })) },
                  { path: "revivals", lazy: () => import("@/features/admin/pages").then((m) => ({ Component: m.RevivalQueuePage })) },
                  { path: "clubs", lazy: () => import("@/features/admin/pages").then((m) => ({ Component: m.AdminClubsPage })) },
                  { path: "people", lazy: () => import("@/features/admin/pages").then((m) => ({ Component: m.UsersPage })) },
                  { path: "people/:id", lazy: () => import("@/features/admin/pages").then((m) => ({ Component: m.PersonRedirect })) },
                  { path: "people/:id/merge", lazy: () => import("@/features/admin/pages").then((m) => ({ Component: m.MergeAccountsPage })) },
                  // Before E34-S06: /admin/users, and /admin/users?user=<id> from older lockout notifications
                  { path: "users", lazy: () => import("@/features/admin/pages").then((m) => ({ Component: m.PersonRedirect })) },
                  { path: "campus-groups", lazy: () => import("@/features/admin/pages").then((m) => ({ Component: m.CampusGroupsPage })) },
                  { path: "reports", lazy: () => import("@/features/reports/pages").then((m) => ({ Component: m.AdminReportsPage })) },
                  { path: "rules", lazy: () => import("@/features/admin/pages").then((m) => ({ Component: m.CommunityRulesPage })) },     // E42-S10
                  { path: "apps", lazy: () => import("@/features/admin/pages").then((m) => ({ Component: m.AdminAppsPage })) },
                  { path: "community", lazy: () => import("@/features/community/pages").then((m) => ({ Component: m.CommunityTopicsPage })) },
                  { path: "community-emoji", lazy: () => import("@/features/emoji/pages").then((m) => ({ Component: m.CommunityEmojiSettings })) },
                  { path: "health", lazy: () => import("@/features/admin/pages").then((m) => ({ Component: m.HealthPage })) },
                  { path: "audit", lazy: () => import("@/features/admin/pages").then((m) => ({ Component: m.AuditLogPage })) },
                  { path: "settings", lazy: () => import("@/features/admin/pages").then((m) => ({ Component: m.PlatformSettingsPage })) },
                ],
              },
            ],
          },

          { path: "*", element: <NotFoundPage /> },
        ],
      },
    ],
  },
];

/** `/feed` (before E34-S03): `?tab=community` goes to Community, anything else to Home's For you. */
function FeedRedirect() {
  const [params] = useSearchParams();
  return <Navigate to={params.get("tab") === "community" ? "/community" : "/#for-you"} replace />;
}

export const router = createBrowserRouter(routes);
