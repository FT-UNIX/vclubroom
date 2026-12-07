import type { RouteObject } from "react-router";
import { createBrowserRouter, Navigate, Outlet, useSearchParams } from "react-router";
import { CantLogInPage, ForgotPasswordPage, LoginPage, RequireAdmin, RequireAuth, ResetPasswordPage, SecondFactorPage } from "@/features/auth";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { ErrorPage } from "./ErrorPage";
import { AppLayout } from "./layouts/AppLayout";
import { NotFoundPage } from "./NotFoundPage";

/**
 * Every route of 08-frontend §4. Exported separately so tests can mount it in a memory router. Each page is loaded
 * lazily from its feature's public index, so each feature becomes its own chunk.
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
          { index: true, lazy: () => import("@/features/home").then((m) => ({ Component: m.IndexPage })) },
          { path: "clubs", lazy: () => import("@/features/discovery").then((m) => ({ Component: m.ClubDirectoryPage })) },
          { path: "clubs/:slug/about", lazy: () => import("@/features/discovery").then((m) => ({ Component: m.PublicClubProfilePage })) },
          { path: "login", element: <LoginPage /> },
          { path: "login/two-factor", element: <SecondFactorPage /> },
          { path: "forgot-password", element: <ForgotPasswordPage /> },
          { path: "reset-password", element: <ResetPasswordPage /> },
          { path: "cant-log-in", element: <CantLogInPage /> },
          { path: "status", lazy: () => import("@/features/platform").then((m) => ({ Component: m.StatusPage })) },
          { path: "changelog", lazy: () => import("@/features/platform").then((m) => ({ Component: m.ChangelogPage })) },
          { path: "rules", lazy: () => import("@/features/platform").then((m) => ({ Component: m.RulesPage })) },     // E42-S09

          // Logged-in users
          {
            element: <RequireAuth><Outlet /></RequireAuth>,
            children: [
              { path: "clubs/new", lazy: () => import("@/features/clubs").then((m) => ({ Component: m.CreateClubPage })) },
              {
                path: "c/:slug",
                lazy: () => import("@/features/clubs").then((m) => ({ Component: m.ClubLayout })),
                children: [
                  { index: true, lazy: () => import("@/features/clubs").then((m) => ({ Component: m.ClubHome })) },
                  { path: "channels", lazy: () => import("@/features/clubs").then((m) => ({ Component: m.ClubChannelsPage })) },
                  { path: "about", lazy: () => import("@/features/clubs").then((m) => ({ Component: m.ClubAboutPage })) },
                  { path: "s/:spaceSlug/:channelSlug", lazy: () => import("@/features/spaces").then((m) => ({ Component: m.ChannelPage })) },
                  { path: "events", lazy: () => import("@/features/calendar").then((m) => ({ Component: m.ClubEventsPage })) },
                  { path: "goals", lazy: () => import("@/features/goals").then((m) => ({ Component: m.ClubGoalsPage })) },
                  { path: "goals/:goalId", lazy: () => import("@/features/goals").then((m) => ({ Component: m.GoalPage })) },
                  { path: "members", lazy: () => import("@/features/membership").then((m) => ({ Component: m.MembersPage })) },
                  { path: "history", lazy: () => import("@/features/history").then((m) => ({ Component: m.ClubHistoryPage })) },
                  {
                    path: "settings",
                    lazy: () => import("@/features/clubs").then((m) => ({ Component: m.ClubSettingsLayout })),
                    children: [
                      { index: true, lazy: () => import("@/features/clubs").then((m) => ({ Component: m.ClubSettingsIndex })) },
                      { path: "profile", lazy: () => import("@/features/clubs").then((m) => ({ Component: m.ClubSettingsProfile })) },
                      { path: "requests", lazy: () => import("@/features/membership").then((m) => ({ Component: m.JoinRequestsPage })) },
                      { path: "invites", lazy: () => import("@/features/membership").then((m) => ({ Component: m.InviteLinksPage })) },
                      { path: "roles", lazy: () => import("@/features/membership").then((m) => ({ Component: m.RolesEditor })) },
                      { path: "groups", lazy: () => import("@/features/groups").then((m) => ({ Component: m.GroupsSettings })) },
                      { path: "spaces", lazy: () => import("@/features/spaces").then((m) => ({ Component: m.SpaceSettings })) },
                      { path: "emoji", lazy: () => import("@/features/emoji").then((m) => ({ Component: m.ClubEmojiSettings })) },
                      { path: "ownership", lazy: () => import("@/features/membership").then((m) => ({ Component: m.OwnershipPanel })) },
                      { path: "reports", lazy: () => import("@/features/reports").then((m) => ({ Component: m.ClubReportsPage })) },
                    ],
                  },
                ],
              },
              { path: "community/reports", lazy: () => import("@/features/reports").then((m) => ({ Component: m.CommunityReportsPage })) },
              { path: "community/posts/:postId", lazy: () => import("@/features/community").then((m) => ({ Component: m.CommunityThreadPage })) },
              // Feed became the For you part of Home, and its Community tab a main tab (U-07): old links still land right
              { path: "feed", element: <FeedRedirect /> },
              { path: "community", lazy: () => import("@/features/home").then((m) => ({ Component: m.CommunityPage })) },
              { path: "messages", lazy: () => import("@/features/conversations").then((m) => ({ Component: m.MessagesPage })) },
              { path: "messages/:id", lazy: () => import("@/features/conversations").then((m) => ({ Component: m.ConversationPage })) },
              { path: "u/:login", lazy: () => import("@/features/profiles").then((m) => ({ Component: m.ProfilePage })) },
              { path: "u/:login/followers", lazy: () => import("@/features/profiles").then((m) => ({ Component: m.FollowersPage })) },   // E42-S07
              { path: "u/:login/following", lazy: () => import("@/features/profiles").then((m) => ({ Component: m.FollowingPage })) },
              { path: "invite/:token", lazy: () => import("@/features/membership").then((m) => ({ Component: m.InviteLinkPage })) },
              { path: "posts/:postId", lazy: () => import("@/features/forum").then((m) => ({ Component: m.PostRedirectPage })) },
              { path: "events/:eventId", lazy: () => import("@/features/calendar").then((m) => ({ Component: m.EventPage })) },
              { path: "calendar", lazy: () => import("@/features/calendar").then((m) => ({ Component: m.CampusCalendarPage })) },
              { path: "notifications", lazy: () => import("@/features/notifications").then((m) => ({ Component: m.NotificationsPage })) },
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
              { path: "oauth/consent", lazy: () => import("@/features/developer").then((m) => ({ Component: m.ConsentPage })) },
              { path: "support", lazy: () => import("@/features/support").then((m) => ({ Component: m.SupportPage })) },
              { path: "support/new", lazy: () => import("@/features/support").then((m) => ({ Component: m.NewTicketPage })) },
              { path: "support/:number", lazy: () => import("@/features/support").then((m) => ({ Component: m.TicketPage })) },
            ],
          },

          // Admins: the whole console (layout + pages) is one lazily loaded chunk of the admin feature
          {
            path: "admin",
            element: <RequireAdmin><Outlet /></RequireAdmin>,
            children: [
              {
                lazy: () => import("@/features/admin").then((m) => ({ Component: m.AdminLayout })),
                children: [
                  { index: true, lazy: () => import("@/features/admin").then((m) => ({ Component: m.OverviewPage })) },
                  { path: "approvals", lazy: () => import("@/features/admin").then((m) => ({ Component: m.ApprovalQueuePage })) },
                  { path: "revivals", lazy: () => import("@/features/admin").then((m) => ({ Component: m.RevivalQueuePage })) },
                  { path: "clubs", lazy: () => import("@/features/admin").then((m) => ({ Component: m.AdminClubsPage })) },
                  { path: "people", lazy: () => import("@/features/admin").then((m) => ({ Component: m.UsersPage })) },
                  { path: "people/:id", lazy: () => import("@/features/admin").then((m) => ({ Component: m.PersonRedirect })) },
                  { path: "people/:id/merge", lazy: () => import("@/features/admin").then((m) => ({ Component: m.MergeAccountsPage })) },
                  // Before E34-S06: /admin/users, and /admin/users?user=<id> from older lockout notifications
                  { path: "users", lazy: () => import("@/features/admin").then((m) => ({ Component: m.PersonRedirect })) },
                  { path: "campus-groups", lazy: () => import("@/features/admin").then((m) => ({ Component: m.CampusGroupsPage })) },
                  { path: "reports", lazy: () => import("@/features/reports").then((m) => ({ Component: m.AdminReportsPage })) },
                  { path: "rules", lazy: () => import("@/features/admin").then((m) => ({ Component: m.CommunityRulesPage })) },     // E42-S10
                  { path: "apps", lazy: () => import("@/features/admin").then((m) => ({ Component: m.AdminAppsPage })) },
                  { path: "community", lazy: () => import("@/features/community").then((m) => ({ Component: m.CommunityTopicsPage })) },
                  { path: "community-emoji", lazy: () => import("@/features/emoji").then((m) => ({ Component: m.CommunityEmojiSettings })) },
                  { path: "health", lazy: () => import("@/features/admin").then((m) => ({ Component: m.HealthPage })) },
                  { path: "audit", lazy: () => import("@/features/admin").then((m) => ({ Component: m.AuditLogPage })) },
                  { path: "settings", lazy: () => import("@/features/admin").then((m) => ({ Component: m.PlatformSettingsPage })) },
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
