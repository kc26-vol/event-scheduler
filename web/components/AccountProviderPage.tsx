import { headers } from "next/headers";
import { currentAccount } from "@/lib/accounts";
import { setting } from "@/lib/auth";
import { getProviderConfig } from "@/lib/provider-config";
import { bindings } from "@/lib/runtime";
import Login from "./Login";
import { recoveryMessage, type knownReason } from "@/lib/line-feedback";

export default async function AccountProviderPage({
  reason,
}: {
  reason?: ReturnType<typeof knownReason>;
}) {
  const env = bindings();
  const req = new Request("https://scheduler.local", {
    headers: await headers(),
  });
  return (
    <Login
      signedIn={Boolean(await currentAccount(req, env))}
      title={(await setting(env.DB, "app_title")) || "Event Scheduler"}
      {...getProviderConfig(env)}
      initialError={recoveryMessage(reason)}
    />
  );
}
