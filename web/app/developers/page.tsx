import { redirect } from "next/navigation";

/** /developers leads to the API reference until #643's docs home (#1368, AD-17). */
export default function Page() {
  redirect("/developers/api");
}
