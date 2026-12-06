import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { bindings, siteTitle } from "@/lib/runtime";
import { currentAccount } from "@/lib/accounts";
import { participantPage } from "@/lib/visibility";
import Workspace from "@/components/Workspace";
export const dynamic = "force-dynamic";
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ screen?: string[] }>;
  searchParams: Promise<{ offline?: string }>;
}) {
  const path = "/" + ((await params).screen ?? []).join("/");
  if (
    !/^\/(|shift-preferences|schedule|staff-detail|attendance|venue|members(?:\/[1-9]\d*)?|staffs(?:\/\d+)?|rooms(?:\/\d+\/roster)?|venue-maps|staffing|volunteer-shifts|sessions(?:\/[1-9]\d*)?|categories|groups|(?:groups\/\d+|categories\/[\w-]+|overall)\/(?:manage|assign)|algorithm|settings|backup|export|public-api|help)$/.test(
      path,
    )
  )
    notFound();
  const env = bindings(),
    hdr = await headers();
  if (env.GEOIP_ENABLED === "1" && hdr.get("cf-ipcountry") !== "JP") notFound();
  const account = await currentAccount(
    new Request("https://scheduler.local", {
      headers: { cookie: hdr.get("cookie") || "" },
    }),
    env,
  );
  if (!account) redirect("/login");
  if (path === "/" && hdr.get("cookie")?.includes("es_review_return=")) redirect("/oauth/resume");
  const offlineShell = (await searchParams).offline === "1";
  const admin = account.role === "admin" && !offlineShell;
  if (!admin && !participantPage(path)) notFound();
  return (
    <Workspace
      path={path}
      admin={admin}
      canSwitchView={account.canSwitchView}
      previewMode={account.previewMode}
      staffId={account.staff_id}
      offlineShell={offlineShell}
      title={await siteTitle()}
    />
  );
}
