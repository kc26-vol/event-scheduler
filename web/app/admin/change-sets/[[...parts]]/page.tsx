import ResumeAdministration from "@/components/ResumeAdministration";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { currentAccount, cookie, digest } from "@/lib/accounts";
import { bindings, siteTitle } from "@/lib/runtime";
import { reviewProposal, adminProposalList } from "@/lib/change-sets";
import { HttpError } from "@/lib/db";
import ChangeReview from "@/components/ChangeReview";
export const dynamic = "force-dynamic";
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ parts?: string[] }>;
  searchParams: Promise<{ status?: string | string[] }>;
}) {
  const { parts = [] } = await params;
  if (
    parts.length &&
    !(
      parts.length === 3 &&
      /^[a-f0-9-]{36}$/.test(parts[0]) &&
      parts[1] === "revisions" &&
      /^[1-9]\d*$/.test(parts[2])
    )
  )
    notFound();
  const env = bindings(),
    hdr = await headers();
  if (env.GEOIP_ENABLED === "1" && hdr.get("cf-ipcountry") !== "JP") notFound();
  const req = new Request("https://scheduler.local", { headers: hdr });
  const account = await currentAccount(req, env);
  const path = ["/admin/change-sets", ...parts].join("/");
  if (!account) redirect("/oauth/login?next=" + encodeURIComponent(path));
  if (account.previewMode) return <ResumeAdministration />;
  if (account.role !== "admin") notFound();
  const session = digest(cookie(req, "es_session"));
  try {
    const detail = parts.length
      ? await reviewProposal(
          env,
          account.id,
          session,
          parts[0],
          Number(parts[2]),
        )
      : null;
    const list = detail
      ? []
      : await adminProposalList(env.DB, account.id, session);
    const { status } = await searchParams;
    return (
      <ChangeReview
        statusFilter={typeof status === "string" ? status : undefined}
        title={await siteTitle()}
        list={list}
        detail={detail}
      />
    );
  } catch (e) {
    if (e instanceof HttpError && [403, 404].includes(e.status)) notFound();
    throw e;
  }
}
