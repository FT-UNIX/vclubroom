/** An image the bundle imports, as Vite gives it (its URL) or as Next gives it ({ src, width, height }). */
export type BundledImage = string | { src: string };

/** Its URL, from either app: Next's import is an object, which an <img src> would print as "[object Object]". */
export function assetUrl(image: BundledImage): string {
  return typeof image === "string" ? image : image.src;
}
