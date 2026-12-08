import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";

export type Profile = components["schemas"]["Profile"];

const profileKeys = { byLogin: (login: string) => ["profile", login.toLowerCase()] as const };

/** Someone's profile (E24-S01): who they are, and the clubs I share with them or that they own. */
export function useProfile(login: string) {
  return useQuery({
    queryKey: profileKeys.byLogin(login),
    queryFn: async () => (await api.GET("/api/users/by-login/{login}/profile", { params: { path: { login } } })).data as Profile,
    enabled: !!login,
    retry: false,
  });
}

export function useChangeBio(login: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (bio: string) => {
      const { error } = await api.PUT("/api/me/profile", { body: { bio } });
      if (error) throw new Error((error as { detail?: string }).detail ?? "Couldn't save your bio.");   // E47-S06
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: profileKeys.byLogin(login) }),
  });
}

export type BlockedPerson = components["schemas"]["BlockedPerson"];
const blockKeys = { mine: ["me", "blocks"] as const };

/** The people I blocked (E25-S01): their content is collapsed for me, and they can't reach me directly. */
export function useBlocks(enabled = true) {
  return useQuery({
    queryKey: blockKeys.mine,
    queryFn: async () => (await api.GET("/api/me/blocks")).data ?? [],
    enabled,
    staleTime: 5 * 60_000,
  });
}

/** The ids of the people I blocked, for collapsing what they wrote. */
export function useBlockedIds(): Set<string> {
  const { data } = useBlocks();
  const list = Array.isArray(data) ? data : [];              // anything else (a failed or odd answer): no one
  return new Set(list.map((b) => b.person?.id ?? "").filter(Boolean));
}

export function useBlock() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ userId, block }: { userId: string; block: boolean }) => {
      if (block) await api.PUT("/api/me/blocks/{userId}", { params: { path: { userId } } });
      else await api.DELETE("/api/me/blocks/{userId}", { params: { path: { userId } } });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: blockKeys.mine }),
  });
}

export type ProfileLook = components["schemas"]["ProfileLook"];

/** How someone's profile looks (E32-S09). */
export function useProfileLook(userId: string | undefined) {
  return useQuery({
    queryKey: ["profile-look", userId ?? ""],
    queryFn: async () => (await api.GET("/api/users/{userId}/look", { params: { path: { userId: userId ?? "" } } })).data as ProfileLook,
    enabled: !!userId,
  });
}

export function useSaveProfileLook(userId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (look: ProfileLook) => {
      const { data, error } = await api.PUT("/api/me/look", { body: look });
      if (error) throw new Error((error as { detail?: string }).detail ?? "Couldn't save your profile's look.");
      return data as ProfileLook;
    },
    onSuccess: (data) => queryClient.setQueryData(["profile-look", userId ?? ""], data),
  });
}

/** Someone's pinned community post (E32-S09), or null. */
export function usePinnedPost(userId: string | undefined) {
  return useQuery({
    queryKey: ["community", "pinned", userId ?? ""],
    queryFn: async () => {
      const { data } = await api.GET("/api/users/{userId}/pinned-community-post", { params: { path: { userId: userId ?? "" } } });
      return (data ?? null) as components["schemas"]["CommunityPostView"] | null;
    },
    enabled: !!userId,
  });
}

/** U-15: my Clubroom name and whether my 42 login shows (Settings › Profile). */
export type MyName = {
  handle: string;
  changeableFrom?: string | null;
  fortyTwoLogin?: string | null;
  showFortyTwoLogin: boolean;
  platformMode: "SHOWN" | "HIDDEN";
  lockedBy?: "PLATFORM" | "ADMIN" | null;
};

export function useMyName() {
  return useQuery({
    queryKey: ["clubroom-name"],
    queryFn: async () => (await api.GET("/api/me/clubroom-name")).data as MyName,
  });
}

export function useChangeName() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (handle: string) => (await api.PUT("/api/me/clubroom-name", { body: { handle } })).data as MyName,
    onSuccess: (data) => {
      queryClient.setQueryData(["clubroom-name"], data);
      void queryClient.invalidateQueries({ queryKey: ["me"] });
    },
  });
}

export function useShowFortyTwoLogin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (show: boolean) =>
      (await api.PUT("/api/me/clubroom-name/forty-two-login", { body: { show } })).data as MyName,
    onSuccess: (data) => queryClient.setQueryData(["clubroom-name"], data),
  });
}

/** Settings › Profile › picture (E42-S01): where it comes from, and what I can switch to. */
export type MyPicture = { source?: "FORTY_TWO" | "UPLOAD" | "INITIALS"; url?: string; fortyTwoUrl?: string; uploadedUrl?: string };

const pictureKey = ["my-picture"] as const;

export function useMyPicture() {
  return useQuery({ queryKey: pictureKey, queryFn: async () => (await api.GET("/api/me/picture")).data as MyPicture });
}

/** After a change my picture shows everywhere: every cached list with me in it is refreshed. */
function usePictureChange<T>(change: (input: T) => Promise<{ data?: MyPicture; error?: unknown }>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: T) => {
      const { data, error } = await change(input);
      if (error) throw new Error((error as { detail?: string }).detail ?? "Couldn't change your picture.");
      return data as MyPicture;
    },
    onSuccess: (data) => {
      queryClient.setQueryData(pictureKey, data);
      void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== pictureKey[0] });
    },
  });
}

export function useChoosePicture() {
  return usePictureChange((source: "FORTY_TWO" | "UPLOAD" | "INITIALS") => api.PUT("/api/me/picture", { body: { source } }));
}

export function useUploadPicture() {
  return usePictureChange((mediaId: string) => api.POST("/api/me/picture/upload", { body: { mediaId } }));
}

export function useDeleteUploadedPicture() {
  return usePictureChange(() => api.DELETE("/api/me/picture/upload"));
}
