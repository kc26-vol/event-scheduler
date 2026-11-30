import AccountRegistration from "@/components/AccountRegistration";
export const dynamic = "force-dynamic";
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string }>;
}) {
  return (
    <AccountRegistration returning={(await searchParams).mode === "login"} />
  );
}
