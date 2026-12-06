import ResumeAdministration from "@/components/ResumeAdministration";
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
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const segments = (await params).screen ?? [];
  const adminArea = segments[0] === "admin";
  const path = "/" + (adminArea ? segments.slice(1) : segments).join("/");
  if (
    adminArea
      ? !/^\/(|sessions(?:\/[1-9]\d*)?|staffing|volunteer-shifts|staffs(?:\/[1-9]\d*)?|attendance|rooms|venue-maps|groups|categories|(?:groups\/\d+|categories\/[\w-]+|overall)\/(?:manage|assign)|algorithm|settings|backup|export|public-api)$/.test(
          path,
        )
      : !participantPage(path)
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
  if (
    !adminArea &&
    path === "/" &&
    hdr.get("cookie")?.includes("es_review_return=")
  )
    redirect("/oauth/resume");
  const query = await searchParams;
  const offlineShell = query.offline === "1";
  const admin = account.role === "admin" && !offlineShell;
  if (adminArea && account.previewMode) return <ResumeAdministration />;
  if (adminArea && !admin) notFound();
  if (adminArea && path === "/") redirect("/admin/sessions");
  const legacyStaffSchedule =
    !adminArea && path === "/" &&
    typeof query.staff === "string" && /^[1-9]\d*$/.test(query.staff);
  // Shared staff and session bookmarks lead administrators to the editor.
  // The legacy home query always selected a person's read-only duty schedule.
  if (
    legacyStaffSchedule ||
    (admin && !adminArea &&
      (path === "/attendance" || /^\/(?:sessions|staffs)\/[1-9]\d*$/.test(path)))
  ) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (typeof value === "string") search.append(key, value);
      else value?.forEach((item) => search.append(key, item));
    }
    const target = legacyStaffSchedule ? "/staff-detail" : "/admin" + path;
    redirect(target + (search.size ? "?" + search : ""));
  }
  return (
    <Workspace
      path={path}
      adminArea={adminArea}
      admin={admin}
      canSwitchView={account.canSwitchView}
      previewMode={account.previewMode}
      staffId={account.staff_id}
      offlineShell={offlineShell}
      title={await siteTitle()}
    />
  );
}
