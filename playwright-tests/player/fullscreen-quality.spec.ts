import { expect, test, type Locator, type Page } from "@playwright/test";

/**
 * The full-screen quality card, in a real browser: the card the Video.js menu draws, its open/close animation and
 * the cap that filters its rows all have to work together, which no jsdom test can see. Every check asks the
 * browser what is actually painted (elementFromPoint), so a card that is open but empty, clipped or covered fails.
 */
test.skip(process.env.ENGINE !== "v10", "controls specific to the Video.js 10 player");

const FIXTURES = `http://127.0.0.1:${process.env.FIXTURE_PORT ?? 5191}`;
const STORAGE_KEY = "luminary-legacy-player-demo";
/** The clear fixture's ladder: 640×360 and 320×180, highest first under Auto. */
const ALL = [/^Auto\b/, /^360p$/, /^180p$/];
const CAPPED = [/^Auto\b/, /^180p$/];

type Theme = "light" | "dark";

async function open(
    page: Page,
    { theme, dataSaver = "off" }: { theme: Theme; dataSaver?: "off" | "light" },
) {
    await page.setViewportSize({ width: 1100, height: 760 });
    await page.addInitScript(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [
        STORAGE_KEY,
        { bare: false },
    ] as const);
    await page.goto(
        `/?master=${encodeURIComponent(`${FIXTURES}/clear/master.m3u8`)}&embed=1&thumbs=0&datasaver=${dataSaver}`,
    );
    await page.evaluate(
        (dark) => document.documentElement.classList.toggle("dark", dark),
        theme === "dark",
    );
    await expect
        .poll(() => page.locator("video").evaluate((v: HTMLVideoElement) => v.readyState), {
            timeout: 15_000,
        })
        .toBeGreaterThanOrEqual(2);
    // The engine has told the player its levels: the card has something to list.
    await expect(
        page.locator(".lmpl-root.lmpl-has-quality-choice, .lmpl-root.lmpl-has-data-saver").first(),
    ).toBeAttached({ timeout: 15_000 });
}

const root = (page: Page) => page.locator(".lmpl-root").first();
const card = (page: Page) => page.locator(".lmpl-card-quality").first();
const qualityButton = (page: Page) => page.locator(".lmpl-opt-quality").first();

async function wake(page: Page) {
    const box = (await root(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
    await page.mouse.move(box.x + box.width / 2 + 5, box.y + box.height / 3 + 5);
}

async function enterFullscreen(page: Page) {
    await wake(page);
    await page.locator(".lmpl-remote media-fullscreen-button").first().click();
    await expect(root(page)).toHaveClass(/lmpl-is-fullscreen/);
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
}

async function exitFullscreen(page: Page) {
    await page.evaluate(() => document.exitFullscreen());
    await expect(root(page)).not.toHaveClass(/lmpl-is-fullscreen/);
}

async function openQuality(page: Page) {
    await wake(page);
    await qualityButton(page).click();
    await expect(card(page)).toHaveAttribute("data-open", "");
}

/** Waits out the open animation: no starting or ending style left on the card or its content. */
async function settled(page: Page) {
    await expect
        .poll(() =>
            card(page).evaluate((el) =>
                [el, el.querySelector(".media-menu-content")!].some(
                    (node) =>
                        node.hasAttribute("data-starting-style") ||
                        node.hasAttribute("data-ending-style"),
                ),
            ),
        )
        .toBe(false);
    await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
}

/** What the browser paints at the middle of an element: whether a click there would land on it. */
const painted = (locator: Locator) =>
    locator.evaluate((el) => {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return false;
        const hit = document.elementFromPoint(r.x + Math.min(24, r.width / 2), r.y + r.height / 2);
        return !!hit && (hit === el || el.contains(hit));
    });

/**
 * The card is open, its title and exactly the expected rows are painted inside it in this order, and nothing
 * about it is see-through: the failure in the field was an open card of the right size with nothing in it.
 */
async function expectQualityCard(page: Page, rows: RegExp[]) {
    await settled(page);
    const c = card(page);
    await expect(c).toBeVisible();
    const style = await c.evaluate((el) => {
        const content = el.querySelector(".media-menu-content")!;
        const cs = getComputedStyle(content);
        const card = el.getBoundingClientRect();
        const box = content.getBoundingClientRect();
        return {
            opacity: Number(cs.opacity) * Number(getComputedStyle(el).opacity),
            visibility: cs.visibility,
            translate: cs.translate,
            contentInside: box.top >= card.top - 1 && box.bottom <= card.bottom + 1,
            text: getComputedStyle(el.querySelector(".lmpl-card-title")!).color,
            background: getComputedStyle(el).backgroundColor,
        };
    });
    expect(style.opacity, "card and content are opaque").toBe(1);
    expect(style.visibility).toBe("visible");
    expect(["none", "0px", "0px 0px"], "content is not moved out of the card").toContain(
        style.translate,
    );
    expect(style.contentInside, "content sits inside the card").toBe(true);
    expect(style.text, "title is not drawn in the card colour").not.toBe(style.background);

    const title = c.locator(".lmpl-card-title");
    await expect(title).toHaveText("Quality");
    expect(await painted(title), "title is painted").toBe(true);

    const visible = c.locator("media-menu-radio-item:visible");
    await expect(visible).toHaveCount(rows.length);
    const cardBox = (await c.boundingBox())!;
    for (let i = 0; i < rows.length; i++) {
        const row = visible.nth(i);
        await expect(row).toHaveText(rows[i]);
        expect(await painted(row), `row ${i} (${await row.textContent()}) is painted`).toBe(true);
        const box = (await row.boundingBox())!;
        expect(
            box.y >= cardBox.y - 1 && box.y + box.height <= cardBox.y + cardBox.height + 1,
            `row ${i} is inside the card`,
        ).toBe(true);
    }
    // Rows are listed top to bottom in the order given.
    const ys = await visible.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().y));
    expect([...ys].sort((a, b) => a - b)).toEqual(ys);
    // Full screen offers the qualities alone: Data Saver is set from the now-playing screen.
    if (await root(page).evaluate((el) => el.classList.contains("lmpl-is-fullscreen"))) {
        await expect(c.locator("[data-data-saver]")).toBeHidden();
    }
}

async function closeByPressingOutside(page: Page) {
    const box = (await root(page).boundingBox())!;
    await page.mouse.click(box.x + box.width - 40, box.y + 120);
    await expect(card(page)).not.toHaveAttribute("data-open", "");
}

for (const theme of ["light", "dark"] as const) {
    test.describe(`full-screen quality card, ${theme}`, () => {
        test("shows its title and every quality the first time it opens", async ({ page }) => {
            await open(page, { theme });
            await enterFullscreen(page);
            await openQuality(page);
            await expectQualityCard(page, ALL);
        });

        test("shows them again after a press outside closes it", async ({ page }) => {
            await open(page, { theme });
            await enterFullscreen(page);
            for (let i = 0; i < 3; i++) {
                await openQuality(page);
                await expectQualityCard(page, ALL);
                await closeByPressingOutside(page);
            }
        });

        test("shows them again after its own button closes it", async ({ page }) => {
            await open(page, { theme });
            await enterFullscreen(page);
            await openQuality(page);
            await expectQualityCard(page, ALL);
            await qualityButton(page).click();
            await expect(card(page)).not.toHaveAttribute("data-open", "");
            await openQuality(page);
            await expectQualityCard(page, ALL);
        });

        test("survives the button pressed again and again, quicker than the animation", async ({
            page,
        }) => {
            await open(page, { theme });
            await enterFullscreen(page);
            await wake(page);
            for (let i = 0; i < 5; i++) {
                await qualityButton(page).click();
                await page.waitForTimeout(40);
            }
            // An odd number of presses leaves it open.
            await expect(card(page)).toHaveAttribute("data-open", "");
            await expectQualityCard(page, ALL);
        });

        test("after a pick, reopens with every quality and the pick checked", async ({ page }) => {
            await open(page, { theme });
            await enterFullscreen(page);
            await openQuality(page);
            await card(page)
                .locator("media-menu-radio-item:visible", { hasText: /^180p$/ })
                .click();
            await expect(card(page)).not.toHaveAttribute("data-open", "");
            await openQuality(page);
            await expectQualityCard(page, ALL);
            await expect(
                card(page).locator('media-menu-radio-item[aria-checked="true"]'),
            ).toHaveText(/^180p$/);
        });

        test("opens in one press straight from the speed card", async ({ page }) => {
            await open(page, { theme });
            await enterFullscreen(page);
            await wake(page);
            await page.locator(".lmpl-opt-speed").first().click();
            await expect(page.locator(".lmpl-card-speed").first()).toHaveAttribute("data-open", "");
            await qualityButton(page).click();
            await expect(card(page)).toHaveAttribute("data-open", "");
            await expect(page.locator(".lmpl-card-speed").first()).not.toHaveAttribute(
                "data-open",
                "",
            );
            await expectQualityCard(page, ALL);
        });

        test("shows every quality after leaving full screen and coming back", async ({ page }) => {
            await open(page, { theme });
            await enterFullscreen(page);
            await openQuality(page);
            await expectQualityCard(page, ALL);
            await exitFullscreen(page);
            await enterFullscreen(page);
            await openQuality(page);
            await expectQualityCard(page, ALL);
        });

        test("follows Data Saver: capped rows leave, and all come back when it is turned off", async ({
            page,
        }) => {
            await open(page, { theme });
            // Data Saver is switched in the windowed card; full screen only lists what it allows.
            await openQuality(page);
            await card(page).locator("[data-data-saver]").click();
            await expect(card(page).locator("[data-data-saver]")).toHaveAttribute(
                "aria-checked",
                "true",
            );
            await closeByPressingOutside(page);
            await enterFullscreen(page);
            await openQuality(page);
            await expectQualityCard(page, CAPPED);
            await closeByPressingOutside(page);
            await exitFullscreen(page);

            await openQuality(page);
            await card(page).locator("[data-data-saver]").click();
            await expect(card(page).locator("[data-data-saver]")).toHaveAttribute(
                "aria-checked",
                "false",
            );
            await closeByPressingOutside(page);
            await enterFullscreen(page);
            await openQuality(page);
            await expectQualityCard(page, ALL);
        });

        test("opened under Data Saver, lists only what the cap allows", async ({ page }) => {
            await open(page, { theme, dataSaver: "light" });
            await enterFullscreen(page);
            await openQuality(page);
            await expectQualityCard(page, CAPPED);
        });
    });
}

test("the full-screen speed card paints all six rates under its title", async ({ page }) => {
    await open(page, { theme: "light" });
    await enterFullscreen(page);
    await wake(page);
    await page.locator(".lmpl-opt-speed").first().click();
    const speed = page.locator(".lmpl-card-speed").first();
    await expect(speed).toHaveAttribute("data-open", "");
    expect(await painted(speed.locator(".lmpl-card-title")), "title is painted").toBe(true);
    const rates = speed.locator("[data-rate]");
    await expect(rates).toHaveText(["0.75×", "1×", "1.25×", "1.5×", "1.75×", "2×"]);
    for (let i = 0; i < 6; i++)
        expect(await painted(rates.nth(i)), `rate ${i} is painted`).toBe(true);
});
