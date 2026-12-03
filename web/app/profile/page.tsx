import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import AccountProfile from "@/components/AccountProfile";
import { currentAccount, linkedProviders } from "@/lib/accounts";
import { knownReason, recoveryMessage } from "@/lib/line-feedback";
import { getProviderConfig } from "@/lib/provider-config";
import { bindings } from "@/lib/runtime";

export const dynamic = "force-dynamic";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const env = bindings();
  const hdr = await headers();
  if (env.GEOIP_ENABLED === "1" && hdr.get("cf-ipcountry") !== "JP") notFound();
  const account = await currentAccount(
    new Request("https://scheduler.local", { headers: hdr }),
    env,
  );
  const reason = knownReason((await searchParams).error);
  if (!account) redirect(reason ? "/login?error=" + reason : "/login");
  return (
    <AccountProfile
      admin={account.role === "admin"}
      accountId={account.id}
      email={account.email}
      linked={await linkedProviders(env.DB, account.id)}
      initialError={recoveryMessage(reason)}
      {...getProviderConfig(env)}
    />
  );
}
