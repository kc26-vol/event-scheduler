import { redirect } from "next/navigation";
import { knownReason } from "@/lib/line-feedback";
export const dynamic = "force-dynamic";
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const reason = knownReason((await searchParams).error);
  redirect(reason ? "/profile?error=" + reason : "/profile");
}
