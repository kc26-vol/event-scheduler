import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { currentAccount } from "@/lib/accounts";
import { setting } from "@/lib/auth";
import { getProviderConfig } from "@/lib/provider-config";
import { bindings } from "@/lib/runtime";
import Login from "./Login";
import { recoveryMessage, type LineReason } from "@/lib/line-feedback";

export default async function AccountProviderPage({
  reason,
}: {
  reason?: LineReason | "provider";
}) {
  const env = bindings();
  const req = new Request("https://scheduler.local", {
    headers: await headers(),
  });
  if (await currentAccount(req, env)) redirect("/");

  return (
    <Login
      title={(await setting(env.DB, "app_title")) || "Event Scheduler"}
      {...getProviderConfig(env)}
      initialError={recoveryMessage(reason)}
    />
  );
}
