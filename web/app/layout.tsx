import type { ReactNode } from "react";
import type { Metadata } from "next";
import { connection } from "next/server";
import GoogleAnalytics from "@/components/GoogleAnalytics";
import { bindings, siteTitle } from "@/lib/runtime";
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
export default async function Layout({ children }: { children: ReactNode }) {
  await connection();
  const { GA_MEASUREMENT_ID, APP_ORIGIN } = bindings();
  return (
    <html lang="ja">
      <body>
        {GA_MEASUREMENT_ID && APP_ORIGIN && (
          <GoogleAnalytics
            measurementId={GA_MEASUREMENT_ID}
            origin={APP_ORIGIN}
          />
        )}
        <SessionChanges />
        {children}
      </body>
    </html>
  );
}
