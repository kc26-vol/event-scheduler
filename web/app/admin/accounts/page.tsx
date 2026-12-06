import ResumeAdministration from "@/components/ResumeAdministration";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import AccountDirectory from "@/components/AccountDirectory";
import AddAdministrator from "@/components/AddAdministrator";
import { currentAccount } from "@/lib/accounts";
import { bindings, siteTitle } from "@/lib/runtime";

export const dynamic = "force-dynamic";
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ add?: string }>;
}) {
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
  if ((await searchParams).add === "admin") {
    const [choices, unlinked] = await env.DB.batch([
      env.DB.prepare(
        `SELECT a.id, a.email, s.name FROM login_accounts a
         LEFT JOIN staffs s ON s.id=a.staff_id
         WHERE a.active=1 AND a.role='staff' ORDER BY coalesce(s.name,a.email),a.email`,
      ),
      env.DB.prepare(
        `SELECT s.id,s.name FROM staffs s
         WHERE NOT EXISTS(SELECT 1 FROM login_accounts a WHERE a.staff_id=s.id)
         ORDER BY s.name,s.id`,
      ),
    ]);
    return (
      <AddAdministrator
        title={await siteTitle()}
        choices={
          choices.results as {
            id: number;
            name: string | null;
            email: string;
          }[]
        }
        unlinked={unlinked.results as { id: number; name: string }[]}
      />
    );
  }
  const [people, title] = await Promise.all([
    env.DB.prepare("SELECT id,name,photo FROM staffs ORDER BY name,id").all<{
      id: number;
      name: string;
      photo: string;
    }>(),
    siteTitle(),
  ]);
  return (
    <AccountDirectory
      title={title}
      self={account.id}
      staff={people.results}
      canSwitchView={account.canSwitchView}
    />
  );
}
