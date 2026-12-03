import { siteTitle } from "@/lib/runtime";
import { shortSiteTitle } from "@/lib/site-title";
export const dynamic = "force-dynamic";
export async function GET() {
  const title = await siteTitle();
  return Response.json(
    {
      id: "/",
      name: title,
      short_name: shortSiteTitle(title),
      lang: "ja",
      start_url: "/",
      scope: "/",
      display: "standalone",
      background_color: "#edf2f8",
      theme_color: "#172f50",
      icons: [
        { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
        {
          src: "/icons/icon-maskable-512.png",
          sizes: "512x512",
          type: "image/png",
          purpose: "maskable",
        },
      ],
      shortcuts: [
        { name: "マイページ", url: "/" },
        { name: "全体スケジュール", url: "/schedule" },
      ],
    },
    {
      headers: {
        "Content-Type": "application/manifest+json",
        "Cache-Control": "no-cache",
      },
    },
  );
}
