import type { Schedule } from "../lib/db";
import { expect, test } from "./fixture";

const title =
  "遠くの会場から参加するチームで実践するオープンソース開発の進め方とコミュニティへの参加方法 " +
  "InteroperabilityWithoutBreakingExistingContributorsWorkflows".repeat(3);
const speakers = [
  "検証用の司会者",
  "ExamplePanelistWithALongUnbrokenNameForResponsiveLayout",
  "検証用の登壇者",
];

test(
  "a volunteer returns to a distant timetable entry after rotating a narrow phone",
  { tag: "@webkit" },
  async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    // Change only this browser's response from the synthetic D1 fixture.
    await page.route("**/api/workspace", async (route) => {
      const incoming = await route.fetch();
      const data = (await incoming.json()) as Schedule;
      const selected = data.sessions.find((s) => s.id === 3)!;
      const rooms = [103, 104].map((id, i) => ({
        id,
        name: "検証用第" + (i + 3) + "会場",
        capacity: 30,
        floor: 1,
      }));
      const sessions = rooms.map((room, i) => ({
        ...selected,
        id: 103 + i,
        room_id: room.id,
        room,
        title: i ? title : "第3会場の合成セッション",
        description: "現地での活動を紹介します。".repeat(25),
        speaker: "",
        speaker_photo: "",
        category: "panel",
        speakers: speakers.map((name, index) => ({
          name,
          role: index === 0 ? ("moderator" as const) : ("speaker" as const),
          photo_url: "",
          profile_url: "",
        })),
      }));
      await route.fulfill({
        response: incoming,
        json: {
          ...data,
          rooms: [...data.rooms, ...rooms],
          sessions: [...data.sessions, ...sessions],
        },
      });
    });

    await page.goto("/schedule");
    const grid = page.getByRole("region", { name: /12月7日/ });
    const entry = grid.getByTitle(title, { exact: true });
    const next = page
      .locator('button[aria-controls="timetable-grid-2026-12-07"]')
      .filter({ hasText: "→" });
    await expect(next).toBeEnabled();
    await grid.scrollIntoViewIfNeeded();
    await expect(entry).not.toBeInViewport();
    for (let i = 0; i < 3; i++) await next.tap();
    await expect(entry).toBeInViewport({ ratio: 0.5 });
    await entry.tap();

    const detail = page.getByRole("dialog", { name: title, exact: true });
    const heading = detail.getByRole("heading", { name: title, exact: true });
    await expect(heading).toBeVisible();
    for (const speaker of speakers)
      await expect(detail.getByText(speaker, { exact: true })).toBeVisible();
    await expect(detail.locator("img")).toHaveCount(0);
    const close = detail.getByRole("button", { name: "閉じる", exact: true });
    const fit = async () => {
      expect(
        await detail.evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        ),
      ).toBeLessThanOrEqual(1);
    };
    await fit();
    await page.setViewportSize({ width: 568, height: 320 });
    await expect(heading).toBeVisible();
    await fit();
    await close.tap();
    await expect(detail).toHaveCount(0);
    await expect(entry).toBeInViewport({ ratio: 0.5 });
    await expect(entry).toBeFocused();
  },
);
