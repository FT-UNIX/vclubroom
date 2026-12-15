import { z } from "zod/mini";   // the tree-shakable build: a form pays for the checks it uses (E43-S15)
import { parseTags } from "./clubForm";

const TAG = /^[a-z0-9-]{2,24}$/;

/** Same limits as the backend's CreateClubRequest, so most mistakes are caught before submitting. */
export const clubFormSchema = z.object({
  name: z.string().check(z.trim(), z.minLength(3, "Use at least 3 characters."), z.maxLength(60, "Use 60 characters or fewer.")),
  tagline: z.string().check(z.trim(), z.maxLength(140, "Use 140 characters or fewer.")),
  category: z.string().check(z.minLength(1, "Choose a category.")),
  description: z.string().check(z.trim(), z.maxLength(5000, "Use 5,000 characters or fewer.")),
  tags: z.string().check(
    z.refine((value) => parseTags(value).length <= 10, "Use 10 tags or fewer."),
    z.refine((value) => parseTags(value).every((tag) => TAG.test(tag)), "Tags are 2–24 lowercase letters, digits or hyphens."),
  ),
});

/**
 * The first of the club rules each field breaks, in the rules' own words (the club profile form, without
 * react-hook-form; zodResolver did this before). Here, so zod still loads with the rules (#744).
 */
export function clubFormProblems(values: z.input<typeof clubFormSchema>): Partial<Record<keyof z.input<typeof clubFormSchema>, string>> {
  const result = clubFormSchema.safeParse(values);
  if (result.success) return {};
  const { fieldErrors } = z.flattenError(result.error);
  return Object.fromEntries(Object.entries(fieldErrors).map(([field, said]) => [field, (said as string[] | undefined)?.[0]]).filter(([, said]) => said));
}
