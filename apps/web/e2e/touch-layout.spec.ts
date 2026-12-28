import { expect, test } from "@playwright/test";
import { AVATARS } from "@congcard/shared/protocol";

test.use({ hasTouch: true, isMobile: true });

test("a returning player can reach both room actions on phones and rotated tablets", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("congcard:avatar", "wizard"));
  await page.goto("/");
  await expect(page.locator('.avatar-preview [aria-pressed="true"] img')).toHaveAttribute("src", /wizard\.svg/);
  await page.evaluate(() => document.fonts.ready);
  for (const [width, height] of [
    [360, 640], [375, 667], [390, 710], [393, 852], [412, 810], [414, 896], [430, 932],
    [768, 1024], [800, 1280], [1280, 800], [900, 1440], [1440, 900]
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(page.locator(".landing-profile form button").first()).toBeInViewport({ ratio: 1 });
    await expect(page.locator(".landing-action-grid button")).toBeInViewport({ ratio: 1 });
    await expect.poll(() => page.evaluate(() => {
      const root = document.documentElement;
      const choices = Array.from(document.querySelectorAll(".avatar-preview button"));
      return root.scrollWidth <= innerWidth && root.scrollHeight <= innerHeight && choices.every((item) => {
        const rect = item.getBoundingClientRect();
        return rect.width >= 44 && rect.height >= 44;
      });
    }), { message: `Profile at ${width}×${height}` }).toBe(true);
  }
});

test("avatar gallery keeps the selected face after a reload and on a direct invitation", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/");
  const picker = page.locator(".avatar-picker");
  await page.locator(".avatar-more").tap();
  const choices = picker.locator(".avatar-choice");
  await expect(choices).toHaveCount(AVATARS.length);
  const names = await choices.evaluateAll((items) => items.map((item) => item.getAttribute("aria-label")));
  expect(new Set(names).size).toBe(AVATARS.length);
  const chosen = await choices.last().getAttribute("aria-label");
  await choices.last().tap();
  await expect(picker).not.toBeVisible();
  const selected = page.locator('.avatar-preview [aria-pressed="true"]');
  await expect(selected).toHaveAttribute("aria-label", chosen!);
  await page.reload();
  await expect(selected).toHaveAttribute("aria-label", chosen!);
  await page.goto("/room/ABC234");
  await expect(page.locator(".invite-profile")).toBeVisible();
  await expect(selected).toHaveAttribute("aria-label", chosen!);
  await page.locator(".avatar-more").tap();
  await picker.locator(".icon-control").tap();
  await expect(picker).not.toBeVisible();
  await expect(selected).toHaveAttribute("aria-label", chosen!);
});
