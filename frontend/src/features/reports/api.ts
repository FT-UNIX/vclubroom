import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";

export type Report = components["schemas"]["ReportView"];
export type ReportTarget = "POST" | "COMMENT" | "MESSAGE" | "USER" | "DIRECT_MESSAGE" | "COMMUNITY_POST" | "ROOM_MESSAGE" | "EMOJI"
  | "PROFILE_PICTURE";
export type ReportReason = "SPAM" | "HARASSMENT" | "INAPPROPRIATE" | "OTHER";

const keys = {
  club: (clubId: string) => ["reports", "club", clubId] as const,
  admin: ["reports", "admin"] as const,
  community: ["reports", "community"] as const,
};

/** E25-S02: anyone signed in reports a post, comment, chat message or person. */
export function useFileReport() {
  return useMutation({
    mutationFn: async (body: { targetType: ReportTarget; targetId: string; reason: ReportReason; details?: string }) =>
      (await api.POST("/api/reports", { body })).data,
  });
}

export function useClubReports(clubId: string) {
  return useQuery({
    queryKey: keys.club(clubId),
    queryFn: async () => (await api.GET("/api/clubs/{clubId}/reports", { params: { path: { clubId } } })).data ?? [],
    enabled: !!clubId,
  });
}

/** E32-S03: reports about community content, for admins and community moderators. */
export function useCommunityReports() {
  return useQuery({ queryKey: keys.community, queryFn: async () => (await api.GET("/api/community/reports")).data ?? [] });
}

export function useAdminReports() {
  return useQuery({ queryKey: keys.admin, queryFn: async () => (await api.GET("/api/admin/reports")).data ?? [] });
}

/** Dismiss (nothing to do) or mark handled; the reporter is told it was handled, never how. */
/** #1215 (MO-1): a club moderator hands a report to the platform admins; it stays in the club's queue. */
export function useSendToAdmins() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (reportId: string) => {
      await api.POST("/api/reports/{reportId}/send-to-admins", { params: { path: { reportId } } });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["reports"] }),
  });
}

export function useDecideReport() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ reportId, handled }: { reportId: string; handled: boolean }) => {
      if (handled) await api.POST("/api/reports/{reportId}/handled", { params: { path: { reportId } } });
      else await api.POST("/api/reports/{reportId}/dismiss", { params: { path: { reportId } } });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["reports"] }),
  });
}

/**
 * OM-4 (#1185): Remove… right on a reported post or comment in the club's queue, with a reason; the author is told,
 * and the report is marked handled (if removing already closed it, that's fine).
 */
export function useRemoveReported() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ report, removal }: { report: Report; removal: { reason: string; note?: string } }) => {
      const id = report.targetId ?? "";
      if (report.targetType === "POST") await api.DELETE("/api/posts/{postId}", { params: { path: { postId: id } }, body: removal });
      else await api.DELETE("/api/comments/{commentId}", { params: { path: { commentId: id } }, body: removal });
      await api.POST("/api/reports/{reportId}/handled", { params: { path: { reportId: report.id ?? "" } } }).catch(() => undefined);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["reports"] }),
  });
}

/** E42-S02: an admin removes a reported profile picture; the reason is for the audit log only. */
export function useRemoveReportedPicture() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ reportId, reason }: { reportId: string; reason: string }) => {
      const { error } = await api.POST("/api/admin/reports/{reportId}/remove-picture", { params: { path: { reportId } }, body: { reason } });
      if (error) throw new Error((error as { detail?: string }).detail ?? "Couldn't remove the picture.");
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["reports"] }),
  });
}

/** E34-S06: open reports about club content across every club, one row per reported item, longest waiting first. */
export function useAdminClubContentReports() {
  return useQuery({
    queryKey: [...keys.admin, "club-content"],
    queryFn: async () => (await api.GET("/api/admin/reports/club-content", { params: { query: { size: 50 } } })).data,
  });
}
