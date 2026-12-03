import { getCloudflareContext } from "@opennextjs/cloudflare";
import { cache } from "react";
import type { Bindings } from "./db";
import { handle } from "./api";
import { setting } from "./auth";
import { DEFAULT_SITE_TITLE } from "./site-title";

export function bindings(): Bindings {
  return getCloudflareContext().env as unknown as Bindings;
}
export const siteTitle = cache(async () => {
  const title = await setting(bindings().DB, "app_title");
  return title.trim() || DEFAULT_SITE_TITLE;
});

export function dispatch(req: Request) {
  return handle(
    req,
    bindings(),
    new URL(req.url).pathname
      .split("/")
      .filter(Boolean)
      .map(decodeURIComponent),
    getCloudflareContext().ctx,
  );
}
