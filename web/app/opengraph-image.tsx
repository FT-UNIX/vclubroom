import { OG_SIZE, OG_TYPE, siteImage } from "../server/og";

// The share preview of every page without its own (E43-S04, NX-4): the duck and "Clubroom" on the night background
export const alt = "Clubroom";
export const size = OG_SIZE;
export const contentType = OG_TYPE;

export default function Image() {
  return siteImage();
}
