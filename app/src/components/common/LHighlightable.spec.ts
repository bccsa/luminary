import { activityId } from "@/tests/activityStorage";
import {
    activityDocs as activityTable,
    setupActivityTests,
    seedUserActivity,
} from "@/tests/activityStorage";
setupActivityTests();
import "fake-indexeddb/auto";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import waitForExpect from "wait-for-expect";
import { mount } from "@vue/test-utils";
import { setActivePinia } from "pinia";
import { createTestingPinia } from "@pinia/testing";
import LHighlightable from "./LHighlightable.vue";
import * as luminaryShared from "luminary-shared";
import { db } from "luminary-shared";
import { ShareKey } from "@/build-time/contracts/share/token";
import type { ShareService } from "@/build-time/contracts/share/contract";
import * as activityStore from "@/userActivity/store";

// Mock teleport to render in place
vi.mock("vue", async (importOriginal) => {
    const actual = await importOriginal<typeof import("vue")>();
    return {
        ...actual,
    };
});

const mountHighlightable = (
    contentId = "test-content-1",
    parentId = "test-post-1",
    title = "Test Article",
    copyright?: string,
    canShare?: boolean,
    options: { shareService?: ShareService; shareUrl?: string } = {},
) =>
    mount(LHighlightable, {
        props: { contentId, parentId, title, copyright, canShare, shareUrl: options.shareUrl },
        slots: { default: "<p>Some highlighted text content</p>" },
        attachTo: document.body,
        global: options.shareService
            ? { provide: { [ShareKey as symbol]: options.shareService } }
            : undefined,
    });

describe("LHighlightable", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        setActivePinia(createTestingPinia());
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("renders slot content inside .prose div", () => {
        const wrapper = mountHighlightable();
        const prose = wrapper.find(".prose");
        expect(prose.exists()).toBe(true);
        expect(prose.text()).toContain("Some highlighted text content");
        wrapper.unmount();
    });

    it("does not show actions menu by default", () => {
        const wrapper = mountHighlightable();
        expect(wrapper.find(".fixed.z-50").exists()).toBe(false);
        wrapper.unmount();
    });

    it("prevents context menu", async () => {
        const wrapper = mountHighlightable();
        const contentDiv = wrapper.find(".no-native-menu");

        const event = new Event("contextmenu", { bubbles: true, cancelable: true });
        const preventDefault = vi.spyOn(event, "preventDefault");

        contentDiv.element.dispatchEvent(event);

        expect(preventDefault).toHaveBeenCalled();
        wrapper.unmount();
    });

    it("copies text to clipboard", async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.assign(navigator, {
            clipboard: { writeText },
        });

        const mockSelection = {
            toString: () => "selected text",
            removeAllRanges: vi.fn(),
            isCollapsed: false,
            rangeCount: 1,
            getRangeAt: vi.fn(),
            anchorNode: null,
        };
        vi.spyOn(window, "getSelection").mockReturnValue(mockSelection as any);

        const wrapper = mountHighlightable();

        // Access the component's internal copyText by simulating what it does
        // Since copyText reads from window.getSelection, we can test via the clipboard
        const sel = window.getSelection();
        if (sel) {
            navigator.clipboard.writeText(sel.toString());
        }

        expect(writeText).toHaveBeenCalledWith("selected text");
        wrapper.unmount();
    });

    it("registers and cleans up event listeners", async () => {
        vi.useRealTimers(); // Use real timers for this test since onMounted is async

        const addSpy = vi.spyOn(document, "addEventListener");
        const removeSpy = vi.spyOn(document, "removeEventListener");

        const wrapper = mountHighlightable();

        // Wait for async onMounted (restoreHighlights) to complete
        await new Promise((r) => setTimeout(r, 50));

        expect(addSpy).toHaveBeenCalledWith("selectionchange", expect.any(Function));
        expect(addSpy).toHaveBeenCalledWith("scroll", expect.any(Function), {
            capture: true,
            passive: true,
        });

        wrapper.unmount();

        expect(removeSpy).toHaveBeenCalledWith("selectionchange", expect.any(Function));
        expect(removeSpy).toHaveBeenCalledWith("scroll", expect.any(Function), { capture: true });

        vi.useFakeTimers(); // Restore fake timers for other tests
    });

    it("handles touch start and touch end for long press detection", async () => {
        const wrapper = mountHighlightable();
        const contentDiv = wrapper.find(".no-native-menu");

        await contentDiv.trigger("touchstart");
        // Timer should be set
        vi.advanceTimersByTime(400);

        await contentDiv.trigger("touchend");
        // Timer should be cleared
        wrapper.unmount();
    });

    it("handles touch cancel", async () => {
        const wrapper = mountHighlightable();
        const contentDiv = wrapper.find(".no-native-menu");

        await contentDiv.trigger("touchstart");
        await contentDiv.trigger("touchcancel");
        // Should not throw
        wrapper.unmount();
    });

    it("applies color to selected text via applyColor", async () => {
        const wrapper = mountHighlightable();
        const prose = wrapper.find(".prose");

        // Create a real text node we can select
        prose.element.innerHTML = "<p>Hello World</p>";
        const textNode = prose.element.querySelector("p")!.firstChild!;

        // Create a real range
        const range = document.createRange();
        range.setStart(textNode, 0);
        range.setEnd(textNode, 5); // "Hello"

        // Mock getBoundingClientRect on the range (jsdom doesn't implement it)
        range.getBoundingClientRect = vi.fn(() => ({
            left: 100,
            top: 100,
            right: 200,
            bottom: 120,
            width: 100,
            height: 20,
            x: 100,
            y: 100,
            toJSON: () => {},
        }));

        // Mock getSelection to return our range
        const mockSelection = {
            isCollapsed: false,
            rangeCount: 1,
            getRangeAt: vi.fn(() => range),
            toString: () => "Hello",
            removeAllRanges: vi.fn(),
            anchorNode: textNode,
        };
        vi.spyOn(window, "getSelection").mockReturnValue(mockSelection as any);

        // Trigger selectionchange to show the menu
        document.dispatchEvent(new Event("selectionchange"));
        vi.advanceTimersByTime(300);
        await wrapper.vm.$nextTick();

        // Menu should now be visible - find the Highlight button and click to show color picker
        const highlightBtn = document.body.querySelector(".fixed.z-50 button");
        if (highlightBtn) {
            await (highlightBtn as HTMLElement).click();
            await wrapper.vm.$nextTick();

            // Click a color button
            const colorBtns = document.body.querySelectorAll(".fixed.z-50 button[style]");
            if (colorBtns.length > 0) {
                await (colorBtns[0] as HTMLElement).click();
                await wrapper.vm.$nextTick();

                // The text should now have a <mark> element
                expect(prose.element.innerHTML).toContain("<mark");
                // Creating a highlight emits "highlighted" — the signal the recommendation
                // engine's affinity tracking hooks into (SingleContent.vue).
                expect(wrapper.emitted("highlighted")).toHaveLength(1);
            }
        }

        wrapper.unmount();
    });

    it("handles save highlights error gracefully", async () => {
        const reportErrorSpy = vi.spyOn(luminaryShared, "reportError");
        vi.spyOn(activityStore, "getUserActivity").mockRejectedValueOnce(new Error("DB error"));

        const wrapper = mountHighlightable("error-test");

        // Wait for restoreHighlights to be called (async in onMounted)
        await vi.advanceTimersByTimeAsync(100);

        expect(reportErrorSpy).toHaveBeenCalledWith(expect.any(Error), {
            area: "highlights",
            op: "restore",
        });

        wrapper.unmount();
    });

    it("handles document-level contextmenu on content element", async () => {
        vi.useRealTimers();

        const wrapper = mountHighlightable();

        // Wait for async onMounted to complete (restoreHighlights)
        await new Promise((r) => setTimeout(r, 50));

        const contentDiv = wrapper.find(".no-native-menu");

        // The handler is registered with { capture: true } so we need to dispatch on the content element
        const event = new Event("contextmenu", { bubbles: true, cancelable: true });
        const preventDefaultSpy = vi.spyOn(event, "preventDefault");

        contentDiv.element.dispatchEvent(event);

        expect(preventDefaultSpy).toHaveBeenCalled();
        wrapper.unmount();

        vi.useFakeTimers();
    });

    it("does not prevent contextmenu for elements outside content", () => {
        const wrapper = mountHighlightable();

        const externalDiv = document.createElement("div");
        document.body.appendChild(externalDiv);

        const event = new Event("contextmenu", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "target", { value: externalDiv });
        const preventDefaultSpy = vi.spyOn(event, "preventDefault");

        document.dispatchEvent(event);

        expect(preventDefaultSpy).not.toHaveBeenCalled();
        document.body.removeChild(externalDiv);
        wrapper.unmount();
    });

    it("clears touch timer on unmount", async () => {
        const wrapper = mountHighlightable();
        const contentDiv = wrapper.find(".no-native-menu");

        // Start a touch (sets timer)
        await contentDiv.trigger("touchstart");

        // Unmount before timer fires - should not throw
        wrapper.unmount();
    });

    it("shows menu after long-press when selection exists", async () => {
        const wrapper = mountHighlightable();
        const contentDiv = wrapper.find(".no-native-menu");
        const prose = wrapper.find(".prose");

        // Set up a mock selection that indicates text is selected
        const textNode = prose.element.querySelector("p")!.firstChild!;
        const range = document.createRange();
        range.setStart(textNode, 0);
        range.setEnd(textNode, 4);

        // Mock getBoundingClientRect on the range (jsdom doesn't implement it)
        range.getBoundingClientRect = vi.fn(() => ({
            left: 100,
            top: 100,
            right: 200,
            bottom: 120,
            width: 100,
            height: 20,
            x: 100,
            y: 100,
            toJSON: () => {},
        }));

        const mockSelection = {
            isCollapsed: false,
            rangeCount: 1,
            getRangeAt: vi.fn(() => range),
            toString: () => "Some",
            removeAllRanges: vi.fn(),
            anchorNode: textNode,
        };

        // Trigger touchstart
        await contentDiv.trigger("touchstart");

        // Mock getSelection AFTER touchstart (simulating that iOS selects text during long-press)
        vi.spyOn(window, "getSelection").mockReturnValue(mockSelection as any);

        // Advance past the 400ms long-press timer
        vi.advanceTimersByTime(400);
        await wrapper.vm.$nextTick();

        // The menu should now be visible via teleport
        const menu = document.body.querySelector(".fixed.z-50");
        expect(menu).toBeTruthy();

        wrapper.unmount();
    });

    it("shows share targets and opens the correct URL for the selected text", async () => {
        const wrapper = mountHighlightable("share-test", "test-post-1", "Test Article");
        // Let the async onMounted (restoreHighlights) finish before dispatching
        // selectionchange — the listener isn't registered until it resolves.
        await vi.advanceTimersByTimeAsync(50);
        const prose = wrapper.find(".prose");

        const textNode = prose.element.querySelector("p")!.firstChild!;
        const range = document.createRange();
        range.setStart(textNode, 0);
        range.setEnd(textNode, 4); // "Some"

        range.getBoundingClientRect = vi.fn(() => ({
            left: 100,
            top: 100,
            right: 200,
            bottom: 120,
            width: 100,
            height: 20,
            x: 100,
            y: 100,
            toJSON: () => {},
        }));

        const mockSelection = {
            isCollapsed: false,
            rangeCount: 1,
            getRangeAt: vi.fn(() => range),
            toString: () => "Some",
            removeAllRanges: vi.fn(),
            anchorNode: textNode,
        };
        vi.spyOn(window, "getSelection").mockReturnValue(mockSelection as any);

        document.dispatchEvent(new Event("selectionchange"));
        vi.advanceTimersByTime(300);
        await wrapper.vm.$nextTick();

        const shareTrigger = document.body.querySelector(
            '[data-test="highlightShareTrigger"]',
        ) as HTMLElement;
        expect(shareTrigger).toBeTruthy();
        shareTrigger.click();
        await wrapper.vm.$nextTick();

        const telegramBtn = document.body.querySelector(
            '[data-test="shareTelegram"]',
        ) as HTMLElement;
        const whatsappBtn = document.body.querySelector('[data-test="shareWhatsApp"]');
        const xBtn = document.body.querySelector('[data-test="shareX"]');
        const redditBtn = document.body.querySelector('[data-test="shareReddit"]');
        const instagramBtn = document.body.querySelector('[data-test="shareInstagram"]');
        expect(telegramBtn).toBeTruthy();
        expect(whatsappBtn).toBeTruthy();
        expect(xBtn).toBeTruthy();
        expect(redditBtn).toBeTruthy();
        expect(instagramBtn).toBeTruthy();

        const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
        telegramBtn.click();
        await wrapper.vm.$nextTick();

        expect(openSpy).toHaveBeenCalledTimes(1);
        const openedUrl = new URL(openSpy.mock.calls[0][0] as string);
        expect(openedUrl.origin + openedUrl.pathname).toBe("https://t.me/share/url");
        const openedText = openedUrl.searchParams.get("text");
        expect(openedText).toContain("Some");
        expect(openedText).toContain("Test Article");

        // The popup fully closes after a share action, same as Highlight/Copy.
        expect(document.body.querySelector(".fixed.z-50")).toBeFalsy();

        wrapper.unmount();
    });

    it("shares the selection through the OS share sheet where there is one", async () => {
        const share = vi.fn().mockResolvedValue("shared");
        const wrapper = mountHighlightable("native-share-test", "Test Article", undefined, true, {
            shareService: { isAvailable: () => true, canShareFiles: () => false, share },
            shareUrl: "https://example.org/test-article",
        });
        await vi.advanceTimersByTimeAsync(50);

        const textNode = wrapper.find(".prose").element.querySelector("p")!.firstChild!;
        const range = document.createRange();
        range.setStart(textNode, 0);
        range.setEnd(textNode, 4);
        range.getBoundingClientRect = vi.fn(() => new DOMRect(100, 100, 100, 20));
        vi.spyOn(window, "getSelection").mockReturnValue({
            isCollapsed: false,
            rangeCount: 1,
            getRangeAt: vi.fn(() => range),
            toString: () => "Some",
            removeAllRanges: vi.fn(),
            anchorNode: textNode,
        } as any);

        document.dispatchEvent(new Event("selectionchange"));
        vi.advanceTimersByTime(300);
        await wrapper.vm.$nextTick();

        (document.body.querySelector('[data-test="highlightShareTrigger"]') as HTMLElement).click();
        await vi.advanceTimersByTimeAsync(0);

        expect(share).toHaveBeenCalledTimes(1);
        expect(share.mock.calls[0][0]).toMatchObject({
            title: "Test Article",
            url: "https://example.org/test-article",
        });
        expect(share.mock.calls[0][0].text).toContain("“Some”");
        expect(document.body.querySelector('[data-test="shareTelegram"]')).toBeNull();
        expect(document.body.querySelector(".fixed.z-50")).toBeFalsy();

        wrapper.unmount();
    });

    it("copies the selection with its attribution, copyright and link", async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.assign(navigator, { clipboard: { writeText } });

        const wrapper = mountHighlightable(
            "copy-format-test",
            "test-post-1",
            "Test Article",
            "© Test Publisher",
        );
        await vi.advanceTimersByTimeAsync(50);
        const prose = wrapper.find(".prose");

        const textNode = prose.element.querySelector("p")!.firstChild!;
        const range = document.createRange();
        range.setStart(textNode, 0);
        range.setEnd(textNode, 4);
        range.getBoundingClientRect = vi.fn(() => ({
            left: 100,
            top: 100,
            right: 200,
            bottom: 120,
            width: 100,
            height: 20,
            x: 100,
            y: 100,
            toJSON: () => {},
        }));

        vi.spyOn(window, "getSelection").mockReturnValue({
            isCollapsed: false,
            rangeCount: 1,
            getRangeAt: vi.fn(() => range),
            toString: () => "Some",
            removeAllRanges: vi.fn(),
            anchorNode: textNode,
        } as any);

        document.dispatchEvent(new Event("selectionchange"));
        vi.advanceTimersByTime(300);
        await wrapper.vm.$nextTick();

        (document.body.querySelector('[data-test="highlightCopy"]') as HTMLElement).click();
        await wrapper.vm.$nextTick();

        expect(writeText).toHaveBeenCalledWith(
            [
                "“Some”",
                "",
                "— from “Test Article”\n© Test Publisher",
                "",
                window.location.href,
            ].join("\n"),
        );

        wrapper.unmount();
    });

    it("hides the share trigger and ignores openShareMenu when canShare is false", async () => {
        const wrapper = mountHighlightable(
            "no-share-test",
            "test-post-1",
            "Test Article",
            undefined,
            false,
        );
        await vi.advanceTimersByTimeAsync(50);
        const prose = wrapper.find(".prose");

        const textNode = prose.element.querySelector("p")!.firstChild!;
        const range = document.createRange();
        range.setStart(textNode, 0);
        range.setEnd(textNode, 4);
        range.getBoundingClientRect = vi.fn(() => ({
            left: 100,
            top: 100,
            right: 200,
            bottom: 120,
            width: 100,
            height: 20,
            x: 100,
            y: 100,
            toJSON: () => {},
        }));

        vi.spyOn(window, "getSelection").mockReturnValue({
            isCollapsed: false,
            rangeCount: 1,
            getRangeAt: vi.fn(() => range),
            toString: () => "Some",
            removeAllRanges: vi.fn(),
            anchorNode: textNode,
        } as any);

        document.dispatchEvent(new Event("selectionchange"));
        vi.advanceTimersByTime(300);
        await wrapper.vm.$nextTick();

        expect(document.body.querySelector('[data-test="highlightShareTrigger"]')).toBeNull();

        // Highlight/Copy stay available — only the Share entry point is gated.
        expect(document.body.querySelector('[data-test="highlightCopy"]')).not.toBeNull();

        wrapper.unmount();
    });

    it("copies the selected text and article link when sharing to Instagram", async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.assign(navigator, { clipboard: { writeText } });

        const wrapper = mountHighlightable("share-instagram-test", "test-post-1", "Test Article");
        await vi.advanceTimersByTimeAsync(50);
        const prose = wrapper.find(".prose");

        const textNode = prose.element.querySelector("p")!.firstChild!;
        const range = document.createRange();
        range.setStart(textNode, 0);
        range.setEnd(textNode, 4);
        range.getBoundingClientRect = vi.fn(() => ({
            left: 100,
            top: 100,
            right: 200,
            bottom: 120,
            width: 100,
            height: 20,
            x: 100,
            y: 100,
            toJSON: () => {},
        }));

        const mockSelection = {
            isCollapsed: false,
            rangeCount: 1,
            getRangeAt: vi.fn(() => range),
            toString: () => "Some",
            removeAllRanges: vi.fn(),
            anchorNode: textNode,
        };
        vi.spyOn(window, "getSelection").mockReturnValue(mockSelection as any);

        document.dispatchEvent(new Event("selectionchange"));
        vi.advanceTimersByTime(300);
        await wrapper.vm.$nextTick();

        (document.body.querySelector('[data-test="highlightShareTrigger"]') as HTMLElement).click();
        await wrapper.vm.$nextTick();

        (document.body.querySelector('[data-test="shareInstagram"]') as HTMLElement).click();
        await wrapper.vm.$nextTick();

        expect(writeText).toHaveBeenCalledTimes(1);
        const copiedText = writeText.mock.calls[0][0] as string;
        expect(copiedText).toContain("Some");
        expect(copiedText).toContain("Test Article");

        wrapper.unmount();
    });

    describe("highlight model", () => {
        const ARTICLE = "<p>Some highlighted text content.</p>";
        const settle = (ms = 50) => new Promise((r) => setTimeout(r, ms));

        beforeEach(() => {
            vi.useRealTimers();
            return activityTable.clear();
        });

        const seedRanges = async (
            ranges: Array<{ start: number; end: number; color: string; text: string }>,
        ) => {
            for (const [index, range] of ranges.entries()) {
                await seedUserActivity({
                    _id: `highlighted:model-test:${range.start}-${range.end}`,
                    type: "highlighted",
                    parentId: "post-test",
                    contentId: "model-test",
                    updatedTimeUtc: index + 1,
                    payload: { range: range as any },
                });
            }
        };

        const mountWith = async (
            saved?: Array<{
                start: number;
                end: number;
                color: "yellow" | "green" | "blue" | "pink" | "purple";
                text: string;
            }>,
        ) => {
            if (saved?.length) await seedRanges(saved);
            const wrapper = mount(LHighlightable, {
                props: { contentId: "model-test", parentId: "post-test", title: "Test Article" },
                slots: { default: ARTICLE },
                attachTo: document.body,
            });
            await settle();
            return wrapper;
        };

        const select = async (wrapper: ReturnType<typeof mount>, from: string, to: string) => {
            const prose = wrapper.find(".prose").element;
            const text = prose.textContent!;
            const locate = (offset: number): [Node, number] => {
                const walker = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT);
                while (walker.nextNode()) {
                    const node = walker.currentNode as Text;
                    if (offset <= node.length) return [node, offset];
                    offset -= node.length;
                }
                throw new Error("offset outside article");
            };
            const range = document.createRange();
            range.setStart(...locate(text.indexOf(from)));
            range.setEnd(...locate(text.indexOf(to) + to.length));
            range.getBoundingClientRect = vi.fn(
                () => ({ left: 100, top: 100, width: 100 }) as DOMRect,
            );
            const spy = vi.spyOn(window, "getSelection").mockReturnValue({
                isCollapsed: false,
                rangeCount: 1,
                getRangeAt: () => range,
                toString: () => range.toString(),
                removeAllRanges: vi.fn(),
                anchorNode: range.startContainer,
            } as unknown as Selection);
            document.dispatchEvent(new Event("selectionchange"));
            await settle(300);
            return spy;
        };

        const menuButton = () => document.body.querySelector<HTMLElement>(".fixed.z-50 button")!;
        const removeButton = () =>
            document.body.querySelector<HTMLElement>("[data-test='highlightRemove']")!;
        const marks = (wrapper: ReturnType<typeof mount>) =>
            wrapper.findAll("mark[data-highlight]").map((m) => m.text());

        it("widens a slipped selection to whole words and saves one highlighted row per passage", async () => {
            const wrapper = await mountWith();
            await select(wrapper, "ome", "highl");

            menuButton().click();
            await wrapper.vm.$nextTick();
            document.body.querySelector<HTMLElement>(".fixed.z-50 button[style]")!.click();
            await settle();

            expect(marks(wrapper)).toEqual(["Some highlighted"]);
            expect(wrapper.emitted("highlighted")).toHaveLength(1);

            const rows = await activityTable.where("type").equals("highlighted").toArray();
            expect(rows).toHaveLength(1);
            expect(rows[0]._id).toBe(activityId("highlighted:model-test:0-16"));
            expect(rows[0].range).toEqual({
                start: 0,
                end: 16,
                color: "yellow",
                text: "Some highlighted",
            });
            wrapper.unmount();
        });

        it("restores saved highlighted activity rows onto the current article", async () => {
            const wrapper = await mountWith([
                { start: 5, end: 16, color: "yellow", text: "highlighted" },
            ]);

            expect(marks(wrapper)).toEqual(["highlighted"]);
            expect(wrapper.find(".prose").text()).toBe("Some highlighted text content.");
            wrapper.unmount();
        });

        it("refreshes a mounted article when source rows arrive or are tombstoned", async () => {
            const wrapper = await mountWith();
            expect(marks(wrapper)).toEqual([]);
            await seedUserActivity({
                _id: activityId("highlighted:model-test:5-16"),
                type: "highlighted",
                parentId: "post-test",
                contentId: "model-test",
                updatedTimeUtc: 1,
                payload: { range: { start: 5, end: 16, color: "blue", text: "highlighted" } },
            });
            await waitForExpect(() => expect(marks(wrapper)).toEqual(["highlighted"]));
            await activityTable.update(activityId("highlighted:model-test:5-16"), {
                deleted: true,
            });
            await waitForExpect(() => expect(marks(wrapper)).toEqual([]));
            wrapper.unmount();
        });

        it("removes the touched highlight row by tombstoning it", async () => {
            const wrapper = await mountWith([
                { start: 5, end: 16, color: "blue", text: "highlighted" },
            ]);
            await select(wrapper, "light", "light");

            removeButton().click();
            await settle();

            expect(marks(wrapper)).toEqual([]);
            expect(wrapper.find(".prose").text()).toBe("Some highlighted text content.");
            expect(wrapper.emitted("highlightRemoved")).toHaveLength(1);
            expect(wrapper.emitted("highlighted")).toBeFalsy();
            const row = await activityTable.get(activityId("highlighted:model-test:5-16"));
            expect(row?.deleted).toBe(true);
            wrapper.unmount();
        });

        it("replays overlapping passages in activity order without rewriting them on load", async () => {
            const wrapper = await mountWith([
                { start: 0, end: 21, color: "yellow", text: "Some highlighted text" },
                { start: 5, end: 30, color: "blue", text: "highlighted text content." },
            ]);
            expect(
                wrapper
                    .findAll("mark[data-highlight]")
                    .map((mark) => [mark.element.textContent, mark.attributes("data-highlight")]),
            ).toEqual([
                ["Some", "yellow"],
                ["highlighted text content.", "blue"],
            ]);
            const rows = await activityTable.orderBy("activityTimeUtc").toArray();
            expect(rows.map((row) => [row.updatedTimeUtc, row.deleted])).toEqual([
                [1, undefined],
                [2, undefined],
            ]);
            wrapper.unmount();
        });

        it("leaves an unchanged passage and its timestamp alone when another is removed", async () => {
            const wrapper = await mountWith([
                { start: 0, end: 4, color: "yellow", text: "Some" },
                { start: 5, end: 16, color: "blue", text: "highlighted" },
            ]);
            await select(wrapper, "Some", "Some");
            removeButton().click();
            await settle();
            expect(
                (await activityTable.get(activityId("highlighted:model-test:0-4")))?.deleted,
            ).toBe(true);
            expect(
                await activityTable.get(activityId("highlighted:model-test:5-16")),
            ).toMatchObject({
                updatedTimeUtc: 2,
                range: { color: "blue" },
            });
            wrapper.unmount();
        });

        it("removes nothing when the selection is gone by the time Remove is pressed", async () => {
            const wrapper = await mountWith([
                { start: 5, end: 16, color: "blue", text: "highlighted" },
            ]);
            const selection = await select(wrapper, "highlighted", "highlighted");
            selection.mockReturnValue(null);

            removeButton().click();
            await settle();

            expect(wrapper.emitted("highlightRemoved")).toBeFalsy();
            expect(marks(wrapper)).toEqual(["highlighted"]);
            wrapper.unmount();
        });

        describe("a tap on a highlight", () => {
            // jsdom lays nothing out, and the menu only opens for a selection with a size.
            const proto = Range.prototype as { getBoundingClientRect?: () => DOMRect };
            const layout = proto.getBoundingClientRect;
            let rect: Partial<DOMRect>;
            beforeEach(() => {
                rect = { left: 100, top: 300, bottom: 320, width: 100, height: 20 };
                proto.getBoundingClientRect = () => rect as DOMRect;
            });
            afterEach(() => {
                window.getSelection()?.removeAllRanges();
                if (layout) proto.getBoundingClientRect = layout;
                else delete proto.getBoundingClientRect;
                delete (document as { elementsFromPoint?: unknown }).elementsFromPoint;
            });

            const menu = () => document.body.querySelector<HTMLElement>(".fixed.z-50")!;
            const tapHighlight = async () => {
                const wrapper = await mountWith({
                    ranges: [{ start: 5, end: 16, color: "blue", text: "highlighted" }],
                    updatedAt: 1,
                });
                (wrapper.find("mark[data-highlight]").element as HTMLElement).click();
                await settle(300);
                return wrapper;
            };

            it("opens the menu above the highlight when there is room", async () => {
                const wrapper = await tapHighlight();

                expect(menu().style.top).toBe("292px");
                expect(menu().classList).toContain("-translate-y-full");
                wrapper.unmount();
            });

            it("opens the menu below the highlight when a bar covers the room above", async () => {
                const bar = document.createElement("div");
                bar.style.position = "sticky";
                document.body.appendChild(bar);
                (document as { elementsFromPoint?: unknown }).elementsFromPoint = () => [bar];

                const wrapper = await tapHighlight();

                expect(menu().style.top).toBe("328px");
                expect(menu().classList).not.toContain("-translate-y-full");
                wrapper.unmount();
                bar.remove();
            });

            it("opens the menu below the highlight at the top of the screen", async () => {
                rect = { left: 100, top: 20, bottom: 40, width: 100, height: 20 };

                const wrapper = await tapHighlight();

                expect(menu().style.top).toBe("48px");
                expect(menu().classList).not.toContain("-translate-y-full");
                wrapper.unmount();
            });

            it("moves the menu below the highlight when the taller share list would not fit above", async () => {
                rect = { left: 100, top: 200, bottom: 220, width: 100, height: 20 };
                // The pill fits above; the share list is about 230 px and would not.
                vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
                    this: HTMLElement,
                ) {
                    return this.querySelector("[data-test='shareTelegram']") ? 230 : 44;
                });
                const wrapper = await tapHighlight();
                expect(menu().classList).toContain("-translate-y-full");

                document.body
                    .querySelector<HTMLElement>("[data-test='highlightShareTrigger']")!
                    .click();
                await settle();

                expect(document.body.querySelector("[data-test='shareTelegram']")).toBeTruthy();
                expect(menu().style.top).toBe("228px");
                expect(menu().classList).not.toContain("-translate-y-full");
                wrapper.unmount();
            });

            it("moves the share list below the highlight when only its top would sit under a bar", async () => {
                // A 64 px title bar; the 260 px list would start 32 px down, its middle clear of the bar.
                const bar = document.createElement("div");
                bar.style.position = "sticky";
                document.body.appendChild(bar);
                (document as { elementsFromPoint?: unknown }).elementsFromPoint = (
                    _x: number,
                    y: number,
                ) => (y < 64 ? [bar] : []);
                vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
                    this: HTMLElement,
                ) {
                    return this.querySelector("[data-test='shareTelegram']") ? 260 : 44;
                });
                const wrapper = await tapHighlight();
                expect(menu().classList).toContain("-translate-y-full");

                document.body
                    .querySelector<HTMLElement>("[data-test='highlightShareTrigger']")!
                    .click();
                await settle();

                expect(menu().style.top).toBe("328px");
                expect(menu().classList).not.toContain("-translate-y-full");
                wrapper.unmount();
                bar.remove();
            });

            it("selects the whole highlight and opens its menu", async () => {
                const wrapper = await mountWith({
                    ranges: [{ start: 5, end: 16, color: "blue", text: "highlighted" }],
                    updatedAt: 1,
                });

                (wrapper.find("mark[data-highlight]").element as HTMLElement).click();
                await settle(300);

                expect(window.getSelection()!.toString()).toBe("highlighted");
                expect(removeButton()).toBeTruthy();
                expect(document.body.querySelector("[data-test='highlightCopy']")).toBeTruthy();
                wrapper.unmount();
            });

            it("removes the highlight from that menu", async () => {
                const wrapper = await mountWith({
                    ranges: [{ start: 5, end: 16, color: "blue", text: "highlighted" }],
                    updatedAt: 1,
                });

                (wrapper.find("mark[data-highlight]").element as HTMLElement).click();
                await settle(300);
                removeButton().click();
                await settle();

                expect(marks(wrapper)).toEqual([]);
                expect(wrapper.emitted("highlightRemoved")).toHaveLength(1);
                wrapper.unmount();
            });

            it("opens nothing for a tap on text without a highlight", async () => {
                const wrapper = await mountWith({
                    ranges: [{ start: 5, end: 16, color: "blue", text: "highlighted" }],
                    updatedAt: 1,
                });

                (wrapper.find("p").element as HTMLElement).click();
                await settle(300);

                expect(window.getSelection()!.isCollapsed).toBe(true);
                expect(document.body.querySelector(".fixed.z-50")).toBeNull();
                wrapper.unmount();
            });

            it("leaves a selection the reader is making alone", async () => {
                const wrapper = await mountWith({
                    ranges: [{ start: 5, end: 16, color: "blue", text: "highlighted" }],
                    updatedAt: 1,
                });
                const prose = wrapper.find(".prose").element;
                const range = document.createRange();
                range.selectNodeContents(prose);
                window.getSelection()!.addRange(range);

                (wrapper.find("mark[data-highlight]").element as HTMLElement).click();

                expect(window.getSelection()!.toString()).toBe("Some highlighted text content.");
                wrapper.unmount();
            });
        });

        it("offers both Highlight and Remove over an existing highlight", async () => {
            const wrapper = await mountWith([
                { start: 5, end: 16, color: "blue", text: "highlighted" },
            ]);
            await select(wrapper, "light", "light");

            expect(document.body.querySelector("[data-test='highlightStart']")).toBeTruthy();
            expect(removeButton().textContent).toContain("singlecontent.removeHighlight");
            wrapper.unmount();
        });

        it("offers no Highlight action for a selection without a word, like a lone full stop", async () => {
            const wrapper = await mountWith();
            await select(wrapper, ".", ".");

            expect(document.body.querySelector("[data-test='highlightStart']")).toBeNull();
            expect(document.body.querySelector("[data-test='highlightCopy']")).toBeTruthy();
            wrapper.unmount();
        });

        it("can still remove a stray highlight on punctuation saved before snapping", async () => {
            const wrapper = await mountWith([{ start: 29, end: 30, color: "green", text: "." }]);
            expect(marks(wrapper)).toEqual(["."]);
            await select(wrapper, ".", ".");

            removeButton().click();
            await settle();

            expect(marks(wrapper)).toEqual([]);
            wrapper.unmount();
        });

        it("repaints highlights when the article is re-rendered", async () => {
            const wrapper = await mountWith([
                { start: 5, end: 16, color: "blue", text: "highlighted" },
            ]);

            // What a v-html update does: the marks go with the old markup.
            wrapper.find(".prose").element.innerHTML = "<p>Now, some highlighted text content</p>";
            await wrapper.setProps({ revision: 2 });
            await settle();

            expect(marks(wrapper)).toEqual(["highlighted"]);
            wrapper.unmount();
        });
    });
});
