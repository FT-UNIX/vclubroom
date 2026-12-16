import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import { refreshPublicPages } from "@/shared/lib/publicPages";
import type { components } from "@/shared/api/schema";
import { ApiError } from "@/shared/api/errors";

export type AdminClub = components["schemas"]["ClubResponse"];
export type RevivalRequest = components["schemas"]["RevivalRequestResponse"];
export type AdminUser = components["schemas"]["AdminUserView"];
export type NewLocalAccount = components["schemas"]["CreateLocalAccountRequest"];
export type ClubStatusFilter = "PENDING_APPROVAL" | "ACTIVE" | "REJECTED" | "ARCHIVED";

/**
 * AF-1 (#1736, WA-5): another admin decided first: the error says so, and the queue refreshes so the card goes.
 */
const DECIDED_ELSEWHERE = new Set(["CLUB_NOT_PENDING", "REVIVAL_NOT_PENDING"]);
export const decidedElsewhere = (error: unknown) => error instanceof ApiError && DECIDED_ELSEWHERE.has(error.code ?? "");
function refreshIfDecided(queryClient: ReturnType<typeof useQueryClient>) {
  return (error: unknown) => {
    if (decidedElsewhere(error)) void queryClient.invalidateQueries({ queryKey: adminKeys.all() });
  };
}

/**
 * P1736-1: where focus goes once a card another admin decided leaves: the next card's first action, or the queue's
 * heading when it was the last.
 */
export function nextInQueue(cardId: string, headingId: string): HTMLElement | null {
  let next = document.getElementById(cardId)?.nextElementSibling;
  while (next && !next.querySelector("button")) next = next.nextElementSibling;
  return next?.querySelector<HTMLElement>("button") ?? document.getElementById(headingId);
}

/** Query keys of the admin console (everything under ["admin"] is refreshed after an admin action). */
export const adminKeys = {
  all: () => ["admin"] as const,
  clubs: (status: ClubStatusFilter) => ["admin", "clubs", status] as const,
  revivals: () => ["admin", "revival-requests"] as const,
  users: (query: string) => ["admin", "users", query] as const,
};

export function useAdminClubs(status: ClubStatusFilter) {
  return useQuery({
    queryKey: adminKeys.clubs(status),
    queryFn: async () => (await api.GET("/api/admin/clubs", { params: { query: { status, size: 100 } } })).data,
  });
}

/** Number shown on the "Approvals" badge of the admin navigation. */
/** E34-S06: active clubs nobody owns any more, for the owner rescue. */
export function useOwnerlessClubs() {
  return useQuery({
    queryKey: [...adminKeys.all(), "clubs", "ownerless"],
    queryFn: async () => (await api.GET("/api/admin/clubs", { params: { query: { status: "ACTIVE", ownerless: true, size: 100 } } })).data,
    // Only what the server marks as ownerless: an older server ignores the filter and would list every club.
    select: (page) => ({ ...page, items: (page?.items ?? []).filter((club) => club.ownerless === true) }),
  });
}

/** E34-S06, the owner rescue: make someone an owner of a club (AdminOwnershipController). */
export function useAssignOwner() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ clubId, userId, reason }: { clubId: string; userId: string; reason: string }) => {
      await api.POST("/api/admin/clubs/{clubId}/owners", { params: { path: { clubId } }, body: { userId, reason } });   // #496
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: adminKeys.all() }),
  });
}

export function usePendingClubCount(): number {
  return useAdminClubs("PENDING_APPROVAL").data?.totalElements ?? 0;
}

export function useApproveClub() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (clubId: string) =>
      (await api.POST("/api/admin/clubs/{clubId}/approve", { params: { path: { clubId } } })).data as AdminClub,
    onSuccess: () => {
      refreshPublicPages();             // the Next.js app's cached public pages too (E43-S04)
      return queryClient.invalidateQueries({ queryKey: adminKeys.all() });
    },
    onError: refreshIfDecided(queryClient),
  });
}

/** Archiving changes the club page and the directory too, so their queries are refreshed with the console's. */
/**
 * CM2-7 (#1206): until when an archived club can be restored, null when it can't. AD-1: only the server says
 * (restoreUntil), never worked out here from the era's end; no field, no Restore.
 */
export function restoreUntil(club: AdminClub, now = Date.now()): Date | null {
  if (club.status !== "ARCHIVED" || !club.restoreUntil) return null;
  const until = new Date(club.restoreUntil);
  return until.getTime() > now ? until : null;
}

/** CM2-7 (#1206): Restore, admins only: the club opens again as it was. */
const REASON_WORDS: Record<string, string> = {
  REASON_REQUIRED: "Add a reason. It goes in the audit log.",
  REASON_TOO_LONG: "Use 500 characters or fewer for the reason.",
};

export function useRestoreClub() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ clubId, reason }: { clubId: string; reason: string }) => {
      try {
        return (await api.POST("/api/admin/clubs/{clubId}/restore", { params: { path: { clubId } }, body: { reason } })).data as AdminClub;
      } catch (error) {
        // failure-copy.md: the reason's two codes in our words (the confirm shows them under its field)
        const words = error instanceof ApiError ? REASON_WORDS[error.code ?? ""] : undefined;
        throw words ? new Error(words) : error;
      }
    },
    onSuccess: () => {
      refreshPublicPages();
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: adminKeys.all() }),
        queryClient.invalidateQueries({ queryKey: ["club"] }),
        queryClient.invalidateQueries({ queryKey: ["public"] }),
      ]);
    },
  });
}

/** CM2-7 (#1206): what archiving would end or close, for the confirm. */
export function useArchivePreview(clubId: string | undefined) {
  return useQuery({
    queryKey: [...adminKeys.all(), "archive-preview", clubId],
    queryFn: async () => (await api.GET("/api/admin/clubs/{clubId}/archive-preview", { params: { path: { clubId: clubId! } } })).data ?? {},
    enabled: !!clubId,
    staleTime: 0,
  });
}

/** "Members are told. 3 upcoming events are cancelled and the people going are told." with the counts the server gave. */
export function archiveConsequences(preview: components["schemas"]["ArchivePreview"] | undefined): string {
  const n = (count: number | undefined, one: string, many: string) => `${count ?? 0} ${count === 1 ? one : many}`;
  if (!preview) return "Members are told. Upcoming events are cancelled and the people going are told.";
  const parts = [`${n(preview.members, "member is", "members are")} told.`];
  if (preview.futureEvents) parts.push(`${n(preview.futureEvents, "upcoming event is", "upcoming events are")} cancelled and the people going are told.`);
  if (preview.runningGoals) parts.push(`${n(preview.runningGoals, "running goal ends", "running goals end")}. Members keep their progress and badges.`);
  const closed = (preview.pendingRequests ?? 0) + (preview.pendingInvitations ?? 0);
  if (closed) parts.push(`${n(closed, "pending request or invitation is", "pending requests and invitations are")} closed, and each person is told.`);
  if (preview.activeInviteLinks) parts.push(`${n(preview.activeInviteLinks, "invite link stops", "invite links stop")} working.`);
  return parts.join(" ");
}

export function useArchiveClub() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ clubId, reason }: { clubId: string; reason: string }) =>
      (await api.POST("/api/admin/clubs/{clubId}/archive", { params: { path: { clubId } }, body: { reason } })).data as AdminClub,
    onSuccess: () => {
      refreshPublicPages();             // the Next.js app's cached public pages too (E43-S04)
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: adminKeys.all() }),
        queryClient.invalidateQueries({ queryKey: ["club"] }),
        queryClient.invalidateQueries({ queryKey: ["public"] }),
      ]);
    },
  });
}

/** Pending revival requests, oldest first (E14-S02). */
export function useRevivalRequests() {
  return useQuery({
    queryKey: adminKeys.revivals(),
    queryFn: async () => (await api.GET("/api/admin/revival-requests", { params: { query: { status: "PENDING", size: 100 } } })).data,
  });
}

/** Number shown on the "Revivals" badge of the admin navigation. */
export function usePendingRevivalCount(): number {
  return useRevivalRequests().data?.totalElements ?? 0;
}

/** A revived club is active again: its page and the directory change too. */
export function useApproveRevival() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (requestId: string) =>
      (await api.POST("/api/admin/revival-requests/{requestId}/approve", { params: { path: { requestId } } })).data as AdminClub,
    onSuccess: () => {
      refreshPublicPages();             // the Next.js app's cached public pages too (E43-S04)
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: adminKeys.all() }),
        queryClient.invalidateQueries({ queryKey: ["club"] }),
        queryClient.invalidateQueries({ queryKey: ["public"] }),
      ]);
    },
    onError: refreshIfDecided(queryClient),
  });
}

export function useRejectRevival() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ requestId, reason }: { requestId: string; reason: string }) =>
      (await api.POST("/api/admin/revival-requests/{requestId}/reject", { params: { path: { requestId } }, body: { reason } })).data,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: adminKeys.all() }),
    onError: refreshIfDecided(queryClient),
  });
}

export function useRejectClub() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ clubId, reason }: { clubId: string; reason: string }) =>
      (await api.POST("/api/admin/clubs/{clubId}/reject", { params: { path: { clubId } }, body: { reason } })).data as AdminClub,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: adminKeys.all() }),
    onError: refreshIfDecided(queryClient),
  });
}

/** Every account, by login (E15-S02); query matches the start of a login or part of a name. */
export function useAdminUsers(query: string) {
  return useQuery({
    queryKey: adminKeys.users(query),
    queryFn: async () => (await api.GET("/api/admin/users", { params: { query: { query: query || undefined, size: 50 } } })).data,
  });
}

export function useCreateUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (account: NewLocalAccount) => (await api.POST("/api/admin/users", { body: account })).data as AdminUser,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["admin", "users"] }),
  });
}

export type Restored = { method?: string; sentTo?: string; temporaryPassword?: string };

/** E37-S06: restore someone's access (never an admin's): a sign-in link by email, or a temporary password. */
export function useRestoreAccess() {
  return useMutation({
    // #1525 (AF-10): the audit log's reason, required (hand-written in the body until the backend's snapshot)
    mutationFn: async ({ userId, method, ticket, reason }: { userId: string; method: "SIGN_IN_LINK" | "TEMPORARY_PASSWORD"; ticket?: string; reason: string }) =>
      (await api.POST("/api/admin/users/{userId}/restore-access", { params: { path: { userId } }, body: { method, ticket, reason } as never })).data as Restored,
  });
}

export type MergePreview = components["schemas"]["MergePreview"];
export type MergeCount = components["schemas"]["MergeCount"];

/** E37-S04: the dry run of merging mergeIn into keep (the same code as the merge, rolled back). */
export function useMergePreview(keepId: string, mergeInId: string | null) {
  return useQuery({
    queryKey: ["admin", "merge", keepId, mergeInId],
    enabled: !!keepId && !!mergeInId,
    queryFn: async () => {
      const { data, error } = await api.GET("/api/admin/users/{userId}/merge", { params: { path: { userId: keepId }, query: { mergeIn: mergeInId ?? "" } } });
      if (error) throw error;
      return data as MergePreview;
    },
  });
}

export function useMergeAccounts() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ keepId, mergeInId, confirmLogin, reason }: { keepId: string; mergeInId: string; confirmLogin: string; reason: string }) =>
      (await api.POST("/api/admin/users/{userId}/merge", { params: { path: { userId: keepId } }, body: { mergeInId, confirmLogin, reason } })).data,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["admin"] }),
  });
}

/** E37-S02: the 42 login an account waits for; "" clears it. */
export function useExpectFortyTwoLogin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ userId, login }: { userId: string; login: string }) =>
      (await api.PATCH("/api/admin/users/{userId}", { params: { path: { userId } }, body: { expectedFortyTwoLogin: login } })).data as AdminUser,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["admin", "users"] }),
  });
}

/** Role and/or status; the server ends that person's sessions (BR-24). */
/** U-16: an admin overrides someone's label; "" goes back to automatic. */
export function useOverrideLabel() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ userId, labelOverride }: { userId: string; labelOverride: string }) =>
      (await api.PATCH("/api/admin/users/{userId}", { params: { path: { userId } }, body: { labelOverride } })).data as AdminUser,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["admin", "users"] }),
  });
}

export function useUpdateUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ userId, platformRole, status, reason }: { userId: string; platformRole?: "USER" | "ADMIN"; status?: "ACTIVE" | "DISABLED"; reason?: string }) =>
      (await api.PATCH("/api/admin/users/{userId}", { params: { path: { userId } }, body: { platformRole, status, reason } })).data as AdminUser,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["admin", "users"] }),
  });
}

export function useResetPassword() {
  return useMutation({
    // #496: the reason goes in the audit log (sent ahead of the server asking for it)
    mutationFn: async ({ userId, temporaryPassword, reason }: { userId: string; temporaryPassword: string; reason: string }) => {
      await api.POST("/api/admin/users/{userId}/password", { params: { path: { userId } }, body: { temporaryPassword, reason } });
    },
  });
}

/** Every personal access token of someone stops working (E20-S02). */
export function useRevokeUserTokens() {
  return useMutation({
    mutationFn: async ({ userId, reason }: { userId: string; reason: string }) => {
      await api.DELETE("/api/admin/users/{userId}/tokens", { params: { path: { userId } }, body: { reason } });   // R9A-7: never in the URL
    },
  });
}

/** For a lost phone (E23-S03): someone else's second factor is turned off, and they're told. */
export function useResetUserTwoFactor() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ userId, reason }: { userId: string; reason: string }) => {
      await api.DELETE("/api/admin/users/{userId}/two-factor", { params: { path: { userId } }, body: { reason } });   // R9A-7
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["admin", "users"] }),
  });
}

export type CampusGroup = components["schemas"]["CampusGroupView"];
export type CampusGroupMember = components["schemas"]["GroupMemberView"];

/** Campus groups are read from GET /api/campus-groups (everyone's list); admins change the manual ones (E15-S03). */
const campusKey = ["campus-groups"] as const;

export function useAdminCampusGroups() {
  return useQuery({
    queryKey: campusKey,
    queryFn: async () => (await api.GET("/api/campus-groups")).data ?? [],
  });
}

export function useCampusGroupMembers(groupId: string, enabled: boolean) {
  return useQuery({
    queryKey: [...campusKey, groupId, "members"],
    queryFn: async () => (await api.GET("/api/admin/campus-groups/{groupId}/members", { params: { path: { groupId } } })).data ?? [],
    enabled,
  });
}

export function useSaveCampusGroup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ groupId, name, description }: { groupId?: string; name?: string; description?: string }) => (groupId
      ? await api.PATCH("/api/admin/campus-groups/{groupId}", { params: { path: { groupId } }, body: { name, description } })
      : await api.POST("/api/admin/campus-groups", { body: { name, description } })).data as CampusGroup,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: campusKey }),
  });
}

/** Spaces that named it lose it from their rules (E13-S03): their lists change too. */
export function useDeleteCampusGroup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ groupId }: { groupId: string }) => {
      await api.DELETE("/api/admin/campus-groups/{groupId}", { params: { path: { groupId } } });
    },
    onSuccess: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: campusKey }),
      queryClient.invalidateQueries({ queryKey: ["club"] }),
    ]),
  });
}

export function useCampusGroupMembership(groupId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ userId, member }: { userId: string; member: boolean }) => {
      const params = { path: { groupId, userId } };
      await (member ? api.PUT("/api/admin/campus-groups/{groupId}/members/{userId}", { params })
        : api.DELETE("/api/admin/campus-groups/{groupId}/members/{userId}", { params }));
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: campusKey }),
  });
}

export type OpsReport = components["schemas"]["OpsReport"];

/** The operations report (E15-S04), refreshed every 30 s while the admin home is open. */
export function useOps() {
  return useQuery({
    queryKey: ["admin", "ops"],
    queryFn: async () => (await api.GET("/api/admin/ops")).data,
    refetchInterval: 30_000,
  });
}

export type AuditEntry = components["schemas"]["AuditEntry"];
export type AuditFilters = { action?: string; actor?: string; target?: string; from?: string; to?: string };

/** U-21: every admin who appears in the log, for the filter. */
export function useAuditActors() {
  return useQuery({
    queryKey: [...adminKeys.all(), "audit-actors"],
    queryFn: async () => (await api.GET("/api/admin/audit/actors")).data ?? [],
  });
}

/** The audit log (E35-S02), newest first, 50 at a time. */
export function useAuditLog(filters: AuditFilters) {
  return useInfiniteQuery({
    queryKey: [...adminKeys.all(), "audit", filters],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => (await api.GET("/api/admin/audit", {
      params: { query: { ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)), ...(pageParam ? { before: pageParam } : {}) } },
    })).data as components["schemas"]["AuditPage"],
    getNextPageParam: (last) => last?.nextBefore ?? undefined,
  });
}

export function useAuditActions() {
  return useQuery({
    queryKey: [...adminKeys.all(), "audit-actions"],
    queryFn: async () => (await api.GET("/api/admin/audit/actions")).data ?? [],
  });
}

/** Names for the admins in the log (the log keeps their ids). */
export function usePeopleNames(ids: string[]) {
  const unique = [...new Set(ids)].sort();
  return useQuery({
    queryKey: ["people-names", ...unique],
    queryFn: async () => {
      // AL-2 (#1679): a person who's gone answers 404; the others still get their names ("Deleted account" for theirs)
      const people = await Promise.all(unique.map(async (id) =>
        (await api.GET("/api/users/{userId}", { params: { path: { userId: id } } }).catch(() => ({ data: undefined }))).data));
      return new Map(people.filter(Boolean).map((p) => [p!.id ?? "", p!.displayName ?? p!.login ?? ""]));
    },
    enabled: unique.length > 0,
  });
}

export type AdminApp = components["schemas"]["AdminAppView"];

/** Every registered app (E31-S03), for Admin › Apps. */
export function useAdminApps() {
  return useQuery({ queryKey: [...adminKeys.all(), "apps"], queryFn: async () => (await api.GET("/api/admin/apps")).data ?? [] });
}

/** Marks an app as a trusted club platform, or not (E31-S03). */
export function useTrustApp() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ appId, trusted, reason }: { appId: string; trusted: boolean; reason: string }) => {
      const { data, error } = await api.PATCH("/api/admin/apps/{appId}", { params: { path: { appId } }, body: { trusted, reason } });   // #496
      if (error) throw new Error((error as { detail?: string }).detail ?? "Couldn't change that.");
      return data;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: adminKeys.all() }),
  });
}

/** U-15: Admin › Settings › "42 logins on profiles". toRename: how many get a made-up name if hidden now. */
export function useFortyTwoLoginsSetting() {
  return useQuery({
    queryKey: [...adminKeys.all(), "forty-two-logins"],
    queryFn: async () => (await api.GET("/api/admin/settings/forty-two-logins")).data as { mode: "SHOWN" | "HIDDEN"; toRename: number },
  });
}

/**
 * How many people a switch would email (NT-7, #1178): admins see the reach before Save. Null while it loads or when the
 * server can't tell; the dialog then just leaves the line out.
 */
export function useFortyTwoLoginsReach(mode: "SHOWN" | "HIDDEN") {
  return useQuery({
    queryKey: [...adminKeys.all(), "forty-two-logins", "reach", mode],
    queryFn: async () => {
      const { data, error } = await api.GET("/api/admin/settings/forty-two-logins/reach", { params: { query: { mode } } });
      if (error) throw new Error("Couldn't count who gets an email.");
      return data.emails;
    },
    retry: false,
  });
}

export function useSwitchFortyTwoLogins() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ mode, reason }: { mode: "SHOWN" | "HIDDEN"; reason: string }) =>
      (await api.PUT("/api/admin/settings/forty-two-logins", { body: { mode, reason } })).data,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: adminKeys.all() }),
  });
}

/** U-15: an admin shows or hides someone's 42 login; "" goes back to the platform's setting. */
export function useFortyTwoLoginVisibility() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ userId, visibility }: { userId: string; visibility: "" | "SHOWN" | "HIDDEN" }) =>
      (await api.PATCH("/api/admin/users/{userId}", { params: { path: { userId } }, body: { fortyTwoLoginVisibility: visibility } })).data as AdminUser,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["admin", "users"] }),
  });
}

/** E42-S10: the community rules' history, newest first; publishedBy is missing for the first, approved text. */
export type RulesVersionSummary = { version: number; publishedAt: string; note?: string | null;
  publishedBy?: { id: string; login?: string; displayName?: string } | null };
export type RulesVersion = RulesVersionSummary & { body: string };

export function useRulesHistory() {
  return useQuery({
    queryKey: [...adminKeys.all(), "community-rules"],
    queryFn: async () => (await api.GET("/api/admin/community-rules/versions")).data as RulesVersionSummary[],
  });
}

export async function fetchRulesVersion(version: number): Promise<RulesVersion> {
  return (await api.GET("/api/admin/community-rules/versions/{version}", { params: { path: { version } } })).data as RulesVersion;
}

export function usePublishRules() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: { baseVersion: number; body: string; note?: string; tellEveryone: boolean }) =>
      (await api.PUT("/api/admin/community-rules", { body })).data,
    onSuccess: () => {
      refreshPublicPages();             // the Next.js app's cached public pages too (E43-S04)
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: adminKeys.all() }),
        queryClient.invalidateQueries({ queryKey: ["public", "community-rules"] }),
      ]);
    },
  });
}

/**
 * Admin > Health's per-instance view (E61-S14, SP-3). Only the Rust backend serves it and it isn't in Java's OpenAPI
 * document, so the type is written here.
 */
export type HealthState = "OPERATIONAL" | "UPDATING" | "DEGRADED" | "DOWN";
export type HealthInstance = {
  instance: string; roles: string[]; version: string | null; revision: string | null; startedAt: string | null;
  lastBeat: string | null; status: HealthState; memory: { used: number; limit: number | null } | null; previousVersion: boolean;
};
export type HealthService = {
  id: string; name: string; status: HealthState; reason: string | null; checkedAt: string | null; newestVersion: string | null;
  instances: HealthInstance[];
  /** By service: live-updates {openConnections}, notifications {backlog, oldestSeconds, failedLastHour, emailsGivenUp},
   * pictures {storageReachable, oldestPendingUploadSeconds}, database {connections, maxConnections, replicationLagSeconds}. */
  signals: Record<string, number | boolean | null>;
};
export type PlatformHealth = { checkedAt: string; deploy: { since: string; version: string | null } | null; services: HealthService[] };

/** Asked every 15 s unless paused (SP-3). */
/** HE-3 (#1064): the rail's and Overview's own look at the services, every 15 s (UXW-62), apart from the Health page's (which pauses). */
export function useServicesDown() {
  const { data } = useQuery({
    queryKey: ["admin", "platform-health", "frame"],
    queryFn: async () => (await api.GET("/api/admin/platform/health" as never)).data as unknown as PlatformHealth,
    refetchInterval: 15_000,
    select: (health) => (health?.services ?? []).some((service) => service.status === "DOWN"),
  });
  return data === true;
}

export function usePlatformHealth(paused: boolean) {
  return useQuery({
    queryKey: ["admin", "platform-health"],
    queryFn: async () => (await api.GET("/api/admin/platform/health" as never)).data as unknown as PlatformHealth,
    refetchInterval: paused ? false : 15_000,
  });
}
