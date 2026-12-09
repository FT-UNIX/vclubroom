import type { Resolver } from "react-hook-form";
import type { z } from "zod/mini";
import type { CreateClubInput } from "./api";
import type { clubFormSchema } from "./clubFormSchema";

/** "Chess, #board-games  chess" → ["chess", "board-games"]: lowercase, no "#", no duplicates. */
export function parseTags(input: string): string[] {
  const tags = input.split(/[\s,]+/).map((tag) => tag.trim().toLowerCase().replace(/^#/, "")).filter(Boolean);
  return [...new Set(tags)];
}

export type ClubFormValues = z.input<typeof clubFormSchema>;

/**
 * The club form's checks (clubFormSchema), loaded the first time they run: a field left or the form sent (#744). zod
 * is about 30 KB, which a club's settings › Profile would otherwise download on every first visit.
 */
export const clubFormResolver: Resolver<ClubFormValues> = async (values, context, options) => {
  const [{ zodResolver }, { clubFormSchema }] = await Promise.all([import("@hookform/resolvers/zod"), import("./clubFormSchema")]);
  return zodResolver(clubFormSchema)(values, context, options);
};

export const emptyClubForm: ClubFormValues = { name: "", tagline: "", category: "", description: "", tags: "" };

export function toCreateClubRequest(values: ClubFormValues): CreateClubInput {
  return {
    name: values.name.trim(),
    tagline: values.tagline.trim() || undefined,
    description: values.description.trim() || undefined,
    category: values.category,
    tags: parseTags(values.tags),
  };
}