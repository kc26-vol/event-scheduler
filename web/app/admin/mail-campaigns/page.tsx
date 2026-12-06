import ResumeAdministration from "@/components/ResumeAdministration";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { currentAccount } from "@/lib/accounts";
import { bindings, siteTitle } from "@/lib/runtime";
import MailCampaigns from "@/components/MailCampaigns";

export const dynamic = "force-dynamic";

export default async function MailCampaignPage() {
  const env = bindings();
  const hdr = await headers();
  if (env.GEOIP_ENABLED === "1" && hdr.get("cf-ipcountry") !== "JP") notFound();
  const account = await currentAccount(
    new Request("https://scheduler.local", { headers: hdr }),
    env,
  );
  if (!account) redirect("/login");
  if (account.previewMode) return <ResumeAdministration />;
  if (account.role !== "admin") notFound();
  return <MailCampaigns title={await siteTitle()} />;
}
