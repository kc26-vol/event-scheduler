import type { Schedule } from "../lib/db";
import { expect, test } from "./fixture";

test(
  "session details load responsive speaker portraits and fall back to an available local image",
  { tag: ["@desktop", "@mobile", "@webkit"] },
  async ({ page }) => {
    // Solid-color synthetic WebPs have the same pixel density as the real endpoints.
    const portraits = {
      64: Buffer.from(
        "UklGRiQAAABXRUJQVlA4TBcAAAAvP8APAAfQqs70rv8BICH8f69F9D/1AwA=",
        "base64",
      ),
      128: Buffer.from(
        "UklGRiQAAABXRUJQVlA4TBcAAAAvf8AfAAfQqs70rv9hABLC//9KRP9T/wA=",
        "base64",
      ),
    };
    const fallback = "/uploads/synthetic-presenter.webp";
    const source = "https://avatars.sched.co/a/bc/123456/avatar.jpg?abc";
    const requests: string[] = [];
    page.on("request", (req) => {
      if (new URL(req.url()).hostname === "avatars.sched.co")
        requests.push(req.url());
    });
    await page.route("**/api/workspace", async (route) => {
      const original = await route.fetch();
      const data = (await original.json()) as Schedule;
      data.sessions.find((s) => s.id === 2)!.speakers = [
        {
          name: "Source credit",
          role: "speaker",
          profile_url: "https://ossjapan2026.sched.com/speaker/example",
          photo_url: "",
          source_photo_url: source,
        },
        {
          name: "Local credit",
          role: "moderator",
          profile_url: "https://ossjapan2026.sched.com/moderator/local",
          photo_url: fallback,
        },
      ];
      await route.fulfill({ response: original, json: data });
    });
    for (const [width, bytes] of Object.entries(portraits)) {
      await page.route(
        "**/api/speaker-portrait/2/0/" + width + ".webp",
        (route) => route.fulfill({ contentType: "image/webp", body: bytes }),
      );
    }
    await page.route("**/api/speaker-portrait/2/1/*.webp", (route) =>
      route.fulfill({ status: 404 }),
    );
    await page.route("**" + fallback, (route) =>
      route.fulfill({ contentType: "image/webp", body: portraits[64] }),
    );

    async function verifyPictures() {
      const sourceImage = page
        .getByRole("listitem")
        .filter({ has: page.getByRole("link", { name: "Source credit" }) })
        .locator("img");
      await sourceImage.scrollIntoViewIfNeeded();
      await expect(sourceImage).toHaveAttribute(
        "srcset",
        "/api/speaker-portrait/2/0/64.webp 1x, /api/speaker-portrait/2/0/128.webp 2x",
      );
      await expect
        .poll(() =>
          sourceImage.evaluate((img: HTMLImageElement) => img.naturalWidth),
        )
        .toBe(64);
      const localImage = page
        .getByRole("listitem")
        .filter({ has: page.getByRole("link", { name: "Local credit" }) })
        .locator("img");
      await localImage.scrollIntoViewIfNeeded();
      await expect(localImage).toHaveAttribute("src", fallback);
      await expect
        .poll(() =>
          localImage.evaluate((img: HTMLImageElement) =>
            img.currentSrc ? new URL(img.currentSrc).pathname : "",
          ),
        )
        .toBe(fallback);
      await expect
        .poll(() =>
          localImage.evaluate((img: HTMLImageElement) => img.naturalWidth),
        )
        .toBe(64);
      expect(requests).toHaveLength(0);
    }
    await page.goto("/sessions/2");
    await verifyPictures();
    await page.goto("/shift-preferences?day=2026-12-07");
    await page
      .getByRole("button", { name: "コミュニティ活動の始め方の詳細" })
      .click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await verifyPictures();
  },
);
