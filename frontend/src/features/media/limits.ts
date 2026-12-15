import { isolate } from "@/shared/lib/bidi";
/**
 * What the server takes (application.yml media.limits, MediaPurpose), checked in the browser first so a phone never
 * sends a file that will be refused (PT-32, #1370). The server checks again.
 */
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"];
export const AUDIO_TYPES = ["audio/mpeg", "audio/ogg", "audio/wav", "audio/webm"];
export const VIDEO_TYPES = ["video/mp4", "video/webm"];
/** IV14-2: `accept` lists exactly these, never image/*, so SVG and HEIC aren't offered to fail later. */
export const IMAGE_ACCEPT = IMAGE_TYPES.join(",");
export const ANY_ACCEPT = [...IMAGE_TYPES, ...VIDEO_TYPES, ...AUDIO_TYPES].join(",");

const MB = 1024 * 1024;
export const MAX_BYTES = { image: 10 * MB, audio: 50 * MB, video: 90 * MB } as const;
export type Kind = keyof typeof MAX_BYTES;

export function kindOf(file: { type: string }): Kind | null {
  if (IMAGE_TYPES.includes(file.type)) return "image";
  if (AUDIO_TYPES.includes(file.type)) return "audio";
  if (VIDEO_TYPES.includes(file.type)) return "video";
  return null;
}

const NOUN: Record<Kind, string> = { image: "Pictures", audio: "Audio files", video: "Videos" };

/** PT-32: "{file} is too big. Pictures can be up to 10 MB." */
export const tooBig = (name: string, kind: Kind) => `${isolate(name)} is too big. ${NOUN[kind]} can be up to ${MAX_BYTES[kind] / MB} MB.`;
/** PT-32: "{file} can't be uploaded here. Use JPG, PNG, GIF or WebP." (or any picture, video or audio file). */
export const wrongType = (name: string, picturesOnly: boolean) =>
  `${isolate(name)} can't be uploaded here. ${picturesOnly ? "Use JPG, PNG, GIF or WebP." : "Use a picture, video or audio file."}`;
/** IV14-4: the limits, under each picker before choosing. */
export const PICTURE_HINT = "JPG, PNG, GIF or WebP, up to 10 MB.";
export const ANY_HINT = "Pictures up to 10 MB, videos up to 90 MB, audio up to 50 MB.";

/** The first problem with a file for a picker, in PT-32's words, or null. */
export function problemWith(file: File, picturesOnly: boolean): string | null {
  const kind = kindOf(file);
  if (!kind || (picturesOnly && kind !== "image")) return wrongType(file.name, picturesOnly);
  if (file.size > MAX_BYTES[kind]) return tooBig(file.name, kind);
  return null;
}

/**
 * problemWith under the name other features use. A name of its own here (not only a rename in index.ts), so a test
 * that mocks the feature with this module's exports gets it too.
 */
export const fileProblem = problemWith;

/** Purposes that take pictures only, whatever else uploads allow (a club's avatar, an event's cover, …). */
export const IMAGE_ONLY = ["CLUB_AVATAR", "CLUB_BANNER", "EVENT_COVER", "PROFILE_BANNER", "GROUP_PICTURE", "EMOJI"] as string[];
