import type { ReactNode } from "react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { siteTitle } from "@/lib/runtime";
import { shortSiteTitle } from "@/lib/site-title";
import "./style.css";
import SessionChanges from "@/components/SessionChanges";
export async function generateMetadata(): Promise<Metadata> {
  await connection();
  const title = await siteTitle();
  return {
    title,
    applicationName: title,
    manifest: "/manifest.webmanifest",
    appleWebApp: { capable: true, title: shortSiteTitle(title) },
  };
}
export const viewport = {
  themeColor: "#172f50",
  width: "device-width",
  initialScale: 1,
};
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="ja">
      <body>
        <SessionChanges />
        {children}
      </body>
    </html>
  );
}
