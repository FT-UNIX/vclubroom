import { keepPreviousData, type QueryClient, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { membershipKeys } from "./keys";

export type MemberSummary = components["schemas"]["MemberSummaryResponse"];
export type MembershipView = components["schemas"]["MembershipView"];
export type ClubPermission = NonNullable<MembershipView["permissions"]>[number];
export type JoinRequest = components["schemas"]["JoinRequestView"];
type JoinResponse = components["schemas"]["JoinResponse"];
export type OwnershipInvitation = components["schemas"]["InvitationView"];
export type UserSummary = components["schemas"]["UserSummary"];
export type Member = components["schemas"]["MemberResponse"];
export type ClubRole = components["schemas"]["ClubRoleView"];
export type PermissionInfo = components["schemas"]["PermissionInfo"];
export type RoleInput = components["schemas"]["RoleRequest"];
export type InviteLink = components["schemas"]["InviteLinkView"];
export type CreatedInviteLink = components["schemas"]["CreatedInviteLink"];
export type InviteLinkPreview = components["schemas"]["InviteLinkPreview"];

/** A club's invite links (E07-S05), for members who may approve members. */
export function useInviteLinks(clubId: string) {
  return useQuery({
    queryKey: membershipKeys.inviteLinks(clubId),
    queryFn: async () => (await api.GET("/api/clubs/{clubId}/invite-links", { params: { path: { clubId } } })).data ?? [],
    enabled: !!clubId,
  });
}

export function useCreateInviteLink(clubId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: { expiresInHours: number; maxUses?: number }) =>
      (await api.POST("/api/clubs/{clubId}/invite-links", { params: { path: { clubId } }, body })).data as CreatedInviteLink,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: membershipKeys.inviteLinks(clubId) }),
  });
}

export function useRevokeInviteLink(clubId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (linkId: string) => {
      await api.DELETE("/api/clubs/{clubId}/invite-links/{linkId}", { params: { path: { clubId, linkId } } });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: membershipKeys.inviteLinks(clubId) }),
  });
}

export function useInviteLinkPreview(token: string, enabled = true) {
  return useQuery({
    queryKey: membershipKeys.inviteLink(token),
    queryFn: async () => (await api.GET("/api/invite-links/{token}", { params: { path: { token } } })).data as InviteLinkPreview,
    retry: false,
    enabled,
  });
}

/** #1128: an invite link for a visitor who isn't logged in: what may be shown of the club, never who sent it. */
export function usePublicInvite(token: string, enabled: boolean) {
  return useQuery({
    queryKey: [...membershipKeys.inviteLink(token), "public"] as const,
    queryFn: async () => (await api.GET("/api/public/invites/{token}", { params: { path: { token } } })).data!,
    enabled,
    retry: false,
  });
}

export function useJoinThroughInviteLink(token: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => (await api.POST("/api/invite-links/{token}/join", { params: { path: { token } } })).data,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["club"] }),
  });
}

/** Member count and owners of a club, for the club page (any logged-in user). */
export function useMemberSummary(clubId: string) {
  return useQuery({
    queryKey: membershipKeys.summary(clubId),
    queryFn: async () =>
      (await api.GET("/api/clubs/{clubId}/member-summary", { params: { path: { clubId } } })).data as MemberSummary,
    enabled: !!clubId,
  });
}

/** My membership, roles, permissions and pending request in a club: drives which controls the UI shows. */
export function useMyMembership(clubId: string, enabled = true) {
  return useQuery({
    queryKey: membershipKeys.me(clubId),
    queryFn: async () =>
      (await api.GET("/api/clubs/{clubId}/membership/me", { params: { path: { clubId } } })).data as MembershipView,
    enabled,
  });
}

/** The queue of an APPROVAL club, oldest first (MEMBER_APPROVE only: pass enabled = can(…) to skip a sure 403). */
export function useJoinRequests(clubId: string, enabled = true) {
  return useQuery({
    queryKey: membershipKeys.joinRequests(clubId),
    queryFn: async () => (await api.GET("/api/clubs/{clubId}/join-requests", {
      params: { path: { clubId }, query: { status: "PENDING" } },
    })).data ?? [],
    enabled,
  });
}

/** Who is in the club (members only), owners first, 50 per page; query searches names and logins. */
export function useMembers(clubId: string, query: string, roleId?: string) {
  const q = query.trim();
  return useInfiniteQuery({
    queryKey: [...membershipKeys.members(clubId, q), roleId ?? ""],
    queryFn: async ({ pageParam }) => (await api.GET("/api/clubs/{clubId}/members", {
      params: { path: { clubId }, query: { query: q || undefined, roleId: roleId || undefined, page: pageParam, size: 50 } },
    })).data!,
    initialPageParam: 0,
    getNextPageParam: (last) => ((last.page ?? 0) + 1) * (last.size ?? 50) < (last.totalElements ?? 0) ? (last.page ?? 0) + 1 : undefined,
    placeholderData: keepPreviousData,
    enabled: !!clubId,
  });
}

export type BlockedMember = components["schemas"]["BlockedMember"];

/** #1185: "Remove and block…": out of the club, and kept out (a non-member's pending request is cancelled too). */
export function useBlockMember(clubId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ userId, removal }: { userId: string; removal?: { reason?: string; note?: string } }) => {
      await api.POST("/api/clubs/{clubId}/members/{userId}/block", { params: { path: { clubId, userId } }, body: removal });
    },
    onSuccess: () => Promise.all([refreshClub(queryClient, clubId), queryClient.invalidateQueries({ queryKey: ["club-blocked", clubId] })]),
  });
}

export function useUnblockMember(clubId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (userId: string) => {
      await api.DELETE("/api/clubs/{clubId}/members/{userId}/block", { params: { path: { clubId, userId } } });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["club-blocked", clubId] }),
  });
}

/** "Blocked from {club}", newest first. */
export function useBlockedMembers(clubId: string, enabled = true) {
  return useQuery({
    queryKey: ["club-blocked", clubId],
    queryFn: async () => (await api.GET("/api/clubs/{clubId}/blocked-members", { params: { path: { clubId } } })).data ?? [],
    enabled: enabled && !!clubId,
  });
}

export function useRemoveMember(clubId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ userId, removal }: { userId: string; removal?: { moderation?: boolean; reason?: string; note?: string } }) => {
      // #1185: a removal by someone else carries its reason; leaving (my own) doesn't. #1519 (CM2-10): and whether it's
      // moderation, which turns off their invite links and makes them ask to join again
      await api.DELETE("/api/clubs/{clubId}/members/{userId}", { params: { path: { clubId, userId } }, body: removal });
    },
    onSuccess: () => refreshClub(queryClient, clubId),
  });
}

/** The permission catalogue with labels and descriptions (fixed while the app runs). */
export function usePermissions() {
  return useQuery({
    queryKey: membershipKeys.permissions,
    queryFn: async () => (await api.GET("/api/permissions")).data ?? [],
    staleTime: Infinity,
  });
}

/** The club's roles: Owner, custom roles, Member (members and admins). */
export function useRoles(clubId: string, enabled = true) {
  return useQuery({
    queryKey: membershipKeys.roles(clubId),
    queryFn: async () => (await api.GET("/api/clubs/{clubId}/roles", { params: { path: { clubId } } })).data ?? [],
    enabled: !!clubId && enabled,
  });
}

/**
 * Creating, editing and deleting roles, and giving them out, change permissions: my membership, the member list and
 * the roles under ["club", clubId] are all refreshed.
 */
export function useSaveRole(clubId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ roleId, body }: { roleId?: string; body: RoleInput }) => (roleId
      ? await api.PATCH("/api/clubs/{clubId}/roles/{roleId}", { params: { path: { clubId, roleId } }, body })
      : await api.POST("/api/clubs/{clubId}/roles", { params: { path: { clubId } }, body })).data as ClubRole,
    onSuccess: () => refreshClub(queryClient, clubId),
  });
}

export function useDeleteRole(clubId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (roleId: string) => {
      await api.DELETE("/api/clubs/{clubId}/roles/{roleId}", { params: { path: { clubId, roleId } } });
    },
    onSuccess: () => refreshClub(queryClient, clubId),
  });
}

export function useAssignRoles(clubId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ userId, roleIds }: { userId: string; roleIds: string[] }) => {
      await api.PUT("/api/clubs/{clubId}/members/{userId}/roles", { params: { path: { clubId, userId } }, body: { roleIds } });
    },
    onSuccess: () => refreshClub(queryClient, clubId),
  });
}

/**
 * The club's members, for pickers: without owners for the ownership invitation (only members can become owners),
 * with them for groups.
 */
/** How many people a picker offers at once. */
const PICKER_SIZE = 8;

export function useMemberSearch(clubId: string, query: string, includeOwners = false) {
  const q = query.trim();
  return useQuery({
    queryKey: [...membershipKeys.members(clubId, q), "picker", { includeOwners }] as const,
    queryFn: async () => ((await api.GET("/api/clubs/{clubId}/members", {
      // #1212 (LM-6): a picker never offers someone across a block, nor a disabled account (excludeBlocked does both,
      // #1253); the member list still shows everyone. Owners are read too and left out after, so ask for enough rows
      // that up to 8 others are still there.
      params: { path: { clubId }, query: { query: q, size: includeOwners ? PICKER_SIZE : PICKER_SIZE * 2, excludeBlocked: true } },
    })).data?.items ?? [])
      .filter((member) => includeOwners || !member.owner)
      .slice(0, PICKER_SIZE)
      .map((member): UserSummary => ({ id: member.userId, login: member.login, displayName: member.displayName, avatarUrl: member.avatarUrl })),
    enabled: q.length >= 2,
    placeholderData: keepPreviousData,
  });
}

/**
 * After joining, leaving or a decision, everything under ["club", clubId] is stale: my membership, the member count,
 * the join requests, the member list, later the spaces.
 */
function refreshClub(queryClient: QueryClient, clubId: string) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ["club", clubId] }),
    // M-1c (#1852): the club cards' member counts too (the directory and the landing page: discoveryKeys' "public"
    // clubs and landing, written out here since discovery imports this feature)
    queryClient.invalidateQueries({ queryKey: ["public", "clubs"] }),
    queryClient.invalidateQueries({ queryKey: ["public", "landing"] }),
  ]);
}

export function useJoinClub(clubId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      (await api.POST("/api/clubs/{clubId}/join", { params: { path: { clubId } }, body: {} })).data as JoinResponse,
    onSuccess: () => refreshClub(queryClient, clubId),
  });
}

/**
 * #985 (JR-7): what leaving would remove, asked when the leave dialog opens: my upcoming RSVPs and the goals I have
 * progress on, each with a count and the first few titles.
 */
export function useLeavingCounts(clubId: string, enabled: boolean) {
  const rsvps = useQuery({
    queryKey: ["clubs", clubId, "leaving", "rsvps"],
    queryFn: async () => {
      const { data, error } = await api.GET("/api/clubs/{clubId}/my-upcoming-rsvps", { params: { path: { clubId } } });
      if (error || !data) throw new Error("Couldn't count your RSVPs.");
      return data;
    },
    enabled,
    staleTime: 0,
  });
  const goals = useQuery({
    queryKey: ["clubs", clubId, "leaving", "goals"],
    queryFn: async () => {
      const { data, error } = await api.GET("/api/clubs/{clubId}/my-goal-progress", { params: { path: { clubId } } });
      if (error || !data) throw new Error("Couldn't count your goals.");
      return data;
    },
    enabled,
    staleTime: 0,
  });
  return { rsvps, goals };
}

export function useLeaveClub(clubId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      await api.DELETE("/api/clubs/{clubId}/members/me", { params: { path: { clubId } } });
    },
    onSuccess: () => refreshClub(queryClient, clubId),
  });
}

export function useCancelJoinRequest(clubId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      await api.DELETE("/api/clubs/{clubId}/join-requests/mine", { params: { path: { clubId } } });
    },
    onSuccess: () => refreshClub(queryClient, clubId),
  });
}

export function useDecideJoinRequest(clubId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ requestId, approve }: { requestId: string; approve: boolean }) => {
      const params = { path: { clubId, requestId } };
      if (approve) await api.POST("/api/clubs/{clubId}/join-requests/{requestId}/approve", { params });
      else await api.POST("/api/clubs/{clubId}/join-requests/{requestId}/reject", { params });
    },
    onSuccess: () => refreshClub(queryClient, clubId),
  });
}

/** People whose login starts with, or whose name contains, the query; nothing is asked below 2 characters. */
export function useUserSearch(query: string) {
  const q = query.trim();
  return useQuery({
    queryKey: membershipKeys.userSearch(q),
    queryFn: async () => (await api.GET("/api/users", { params: { query: { query: q, limit: 8 } } })).data ?? [],
    enabled: q.length >= 2,
    placeholderData: keepPreviousData,
  });
}

/** Ownership invitations waiting for my answer, in any club. */
export function useMyInvitations(enabled = true) {
  return useQuery({
    queryKey: membershipKeys.myInvitations,
    queryFn: async () => (await api.GET("/api/me/ownership-invitations")).data ?? [],
    enabled,
  });
}

/** What the club's owners have sent and is still waiting (owners only). */
export function useClubInvitations(clubId: string, enabled = true) {
  return useQuery({
    queryKey: membershipKeys.clubInvitations(clubId),
    queryFn: async () =>
      (await api.GET("/api/clubs/{clubId}/ownership-invitations", { params: { path: { clubId } } })).data ?? [],
    enabled,
  });
}

/** transfer = true: "transfer ownership", the inviter steps down when the invitee accepts. */
export function useInviteOwner(clubId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: { inviteeId: string; transfer: boolean }) => {
      await api.POST("/api/clubs/{clubId}/ownership-invitations", { params: { path: { clubId } }, body });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: membershipKeys.clubInvitations(clubId) }),
  });
}

export function useRevokeInvitation(clubId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (invitationId: string) => {
      await api.DELETE("/api/ownership-invitations/{invitationId}", { params: { path: { invitationId } } });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: membershipKeys.clubInvitations(clubId) }),
  });
}

/** Accepting changes the club (its owners, my roles), so its queries are refreshed along with my inbox. */
export function useAnswerInvitation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ invitation, accept }: { invitation: OwnershipInvitation; accept: boolean }) => {
      const params = { path: { invitationId: invitation.id ?? "" } };
      if (accept) await api.POST("/api/ownership-invitations/{invitationId}/accept", { params });
      else await api.POST("/api/ownership-invitations/{invitationId}/decline", { params });
    },
    onSuccess: (_, { invitation }) => Promise.all([
      queryClient.invalidateQueries({ queryKey: membershipKeys.myInvitations }),
      refreshClub(queryClient, invitation.clubId ?? ""),
    ]),
  });
}

export function useStepDown(clubId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      await api.POST("/api/clubs/{clubId}/owners/me/step-down", { params: { path: { clubId } } });
    },
    // Not awaited: the Ownership tab disappears with the owner role, and the caller's onSuccess must still run.
    onSuccess: () => {
      void refreshClub(queryClient, clubId);
    },
  });
}

export { membershipKeys } from "./keys";
