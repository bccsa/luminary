import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { mount, flushPromises, type VueWrapper } from "@vue/test-utils";
import {
    createInitialState,
    type PlayerControllerApi,
    type PlayerState,
} from "@luminary-media-converter/player-web";
import LuminaryPlayer from "../components/LuminaryPlayer.vue";
import { installTextTrackListShim } from "./helpers";
import BrowsePanel from "../components/BrowsePanel.vue";
import type { PlayerUpNextItem } from "../upNext";
import { DEFAULT_MESSAGES } from "../messages";

installTextTrackListShim();

// The Video.js elements need a real browser; as inert tags the panel, which is plain Vue, is what is tested.
vi.mock("../ui/register", () => ({}));

const CHAPTERS = [
    { startTime: 0, endTime: 60, title: "Intro" },
    { startTime: 60, endTime: 200, title: "Main" },
];
const UP_NEXT: PlayerUpNextItem[] = [
    {
        id: "n1",
        title: "Day 2",
        subtitle: "3 Oct 2026",
        imageUrl: "https://img/n1.jpg",
        section: "Next in series",
    },
    { id: "r1", title: "Other", section: "Related" },
];

function fakeController(state: Partial<PlayerState>): PlayerControllerApi {
    const current = { ...createInitialState(), ...state };
    return {
        load: vi.fn().mockResolvedValue(undefined),
        destroy: vi.fn(),
        getState: () => current,
        subscribe: () => () => {},
    } as unknown as PlayerControllerApi;
}

// jsdom has no media playback; the keep-alive audio pauses on unmount.
HTMLMediaElement.prototype.pause = () => {};
HTMLMediaElement.prototype.play = () => Promise.resolve();

let wrapper: VueWrapper | undefined;

async function mountPlayer(
    props: Record<string, unknown>,
    state: Partial<PlayerState> = { chapters: CHAPTERS, currentTime: 70, duration: 200 },
) {
    wrapper = mount(LuminaryPlayer, {
        attachTo: document.body,
        props: {
            source: { masterUrl: "https://x/master.m3u8" },
            createController: () => fakeController(state),
            ...props,
        },
    });
    await flushPromises();
    return wrapper;
}

async function setFullscreen(on: boolean) {
    Object.defineProperty(document, "fullscreenElement", {
        configurable: true,
        get: () => (on ? document.body : null),
    });
    document.dispatchEvent(new Event("fullscreenchange"));
    await flushPromises();
}

const toggle = () => document.querySelector<HTMLElement>("[data-browse-toggle]")!;
const panel = () => document.querySelector<HTMLElement>(".lmpl-browse");

afterEach(async () => {
    await setFullscreen(false);
    wrapper?.unmount();
    wrapper = undefined;
});

describe("LuminaryPlayer casting, for a host that draws its own control", () => {
    it("says a device is around when the player's own cast button does, and opens its picker", async () => {
        const w = await mountPlayer({}, {});
        const vm = w.vm as unknown as { castAvailable: boolean; showCastPicker: () => void };
        expect(vm.castAvailable).toBe(false);

        const button = document.querySelector<HTMLElement>("media-cast-button")!;
        const clicked = vi.fn();
        button.addEventListener("click", clicked);
        button.setAttribute("data-availability", "available");
        await flushPromises();
        expect(vm.castAvailable).toBe(true);

        vm.showCastPicker();
        expect(clicked).toHaveBeenCalledTimes(1);

        button.setAttribute("data-availability", "unavailable");
        await flushPromises();
        expect(vm.castAvailable).toBe(false);
    });
});

describe("LuminaryPlayer and a host screen", () => {
    it("is not in full screen when the display is taken by the host's own marked screen, and is when it is another element", async () => {
        const w = await mountPlayer({}, {});
        const hostScreen = document.createElement("div");
        hostScreen.setAttribute("data-lmpl-host-screen", "");
        document.body.appendChild(hostScreen);
        Object.defineProperty(document, "fullscreenElement", {
            configurable: true,
            get: () => hostScreen,
        });
        document.dispatchEvent(new Event("fullscreenchange"));
        await flushPromises();
        expect(w.find(".lmpl-root").classes()).not.toContain("lmpl-is-fullscreen");

        await setFullscreen(true);
        expect(w.find(".lmpl-root").classes()).toContain("lmpl-is-fullscreen");
        hostScreen.remove();
    });

    it("hides the seek bar for live audio in its fullscreen screen", async () => {
        const w = await mountPlayer(
            { nowPlaying: { title: "Live audio" } },
            { isAudioOnly: true, live: true, duration: 0 },
        );
        await setFullscreen(true);

        expect(w.find("[data-test='audioFullscreen']").classes()).toContain(
            "lmpl-afs-hide-timeline",
        );
    });
});

describe("LuminaryPlayer browse panel", () => {
    it("offers the button only when there are chapters or up-next items", async () => {
        const w = await mountPlayer({}, {});
        expect(w.find(".lmpl-root").classes()).not.toContain("lmpl-has-browse");
        await w.setProps({ upNext: UP_NEXT });
        expect(w.find(".lmpl-root").classes()).toContain("lmpl-has-browse");
    });

    it("opens in fullscreen with both tabs, the current chapter marked", async () => {
        const w = await mountPlayer({ upNext: UP_NEXT });
        await setFullscreen(true);
        toggle().click();
        await flushPromises();
        expect(panel()).not.toBeNull();
        expect(toggle().getAttribute("aria-expanded")).toBe("true");
        expect(
            [...document.querySelectorAll('[role="tab"]')].map((t) => t.textContent!.trim()),
        ).toEqual(["Chapters", "More"]);
        const rows = [...document.querySelectorAll(".lmpl-chapter")];
        expect(rows.map((r) => r.getAttribute("aria-current"))).toEqual([null, "true"]);
        expect(rows[1]!.textContent).toContain("1:00");
        expect(w.exists()).toBe(true);
    });

    it("does not open while windowed", async () => {
        await mountPlayer({ upNext: UP_NEXT });
        toggle().click();
        await flushPromises();
        expect(panel()).toBeNull();
    });

    it("hides a tab with no entries", async () => {
        await mountPlayer({ upNext: UP_NEXT }, {});
        await setFullscreen(true);
        toggle().click();
        await flushPromises();
        expect(
            [...document.querySelectorAll('[role="tab"]')].map((t) => t.textContent!.trim()),
        ).toEqual(["More in this category"]);
    });

    it("seeks to a tapped chapter and closes", async () => {
        const w = await mountPlayer({});
        const media = w.find("hlsjs-video").element as unknown as { currentTime: number };
        await setFullscreen(true);
        toggle().click();
        await flushPromises();
        document.querySelectorAll<HTMLElement>(".lmpl-chapter")[1]!.click();
        await flushPromises();
        expect(media.currentTime).toBe(60);
        expect(panel()).toBeNull();
    });

    it("lists up-next rows under their section headings and raises upnextselect", async () => {
        const w = await mountPlayer({ upNext: UP_NEXT }, {});
        await setFullscreen(true);
        toggle().click();
        await flushPromises();
        expect(
            [...document.querySelectorAll(".lmpl-browse-heading")].map((h) => h.textContent),
        ).toEqual(["Next in series", "Related"]);
        expect(document.querySelector(".lmpl-upnext-thumb img")!.getAttribute("src")).toBe(
            "https://img/n1.jpg",
        );
        document.querySelectorAll<HTMLElement>(".lmpl-upnext")[0]!.click();
        await flushPromises();
        expect(w.emitted("upnextselect")).toEqual([["n1"]]);
        expect(panel()).toBeNull();
    });

    it("shows the player busy from a pick until something plays, for 15 s at most", async () => {
        await mountPlayer({ upNext: UP_NEXT }, {});
        await setFullscreen(true);
        vi.useFakeTimers();
        try {
            toggle().click();
            await nextTick();
            document.querySelectorAll<HTMLElement>(".lmpl-upnext")[0]!.click();
            await nextTick();
            expect(document.querySelector("[data-test='lmplBusy']")).not.toBeNull();
            vi.advanceTimersByTime(15_000);
            await nextTick();
            expect(document.querySelector("[data-test='lmplBusy']")).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it("shows the player busy while it waits for data it was asked to play, and not once it plays", async () => {
        await mountPlayer({}, { playing: true });
        const video = document.querySelector("hlsjs-video")!;
        video.dispatchEvent(new Event("waiting"));
        await nextTick();
        expect(document.querySelector("[data-test='lmplBusy']")).not.toBeNull();
        video.dispatchEvent(new Event("playing"));
        await nextTick();
        expect(document.querySelector("[data-test='lmplBusy']")).toBeNull();
    });

    it("closes on Escape, on the close button and on a tap outside", async () => {
        await mountPlayer({ upNext: UP_NEXT });
        await setFullscreen(true);
        const open = async () => {
            toggle().click();
            await flushPromises();
            expect(panel()).not.toBeNull();
        };

        await open();
        panel()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await flushPromises();
        expect(panel()).toBeNull();

        await open();
        document.querySelector<HTMLElement>(".lmpl-browse-close")!.click();
        await flushPromises();
        expect(panel()).toBeNull();

        await open();
        document.querySelector<HTMLElement>(".lmpl-browse-scrim")!.click();
        await flushPromises();
        expect(panel()).toBeNull();
    });

    it("closes on leaving fullscreen", async () => {
        await mountPlayer({ upNext: UP_NEXT });
        await setFullscreen(true);
        toggle().click();
        await flushPromises();
        await setFullscreen(false);
        expect(panel()).toBeNull();
    });

    it("moves between tabs with the arrow keys", async () => {
        await mountPlayer({ upNext: UP_NEXT });
        await setFullscreen(true);
        toggle().click();
        await flushPromises();
        const tabs = document.querySelectorAll<HTMLElement>('[role="tab"]');
        expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
        tabs[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
        await flushPromises();
        expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
        expect(document.activeElement).toBe(tabs[1]);
    });
});

const PANEL_CHAPTERS = [
    { startTime: 0, endTime: 60, title: "Opening" },
    { startTime: 60, endTime: 120, title: "Sermon" },
];

const mountPanel = (props: Record<string, unknown> = {}) =>
    mount(BrowsePanel, {
        props: {
            chapters: PANEL_CHAPTERS,
            currentChapter: 0,
            messages: DEFAULT_MESSAGES,
            idPrefix: "test",
            ...props,
        },
    });

describe("BrowsePanel — the chapters", () => {
    it("shows each chapter's preview frame from its middle, cut out of the sprite sheet", () => {
        const asked: number[] = [];
        const wrapper = mountPanel({
            duration: 300,
            thumbnailAt: (seconds: number) => {
                asked.push(seconds);
                return {
                    start: seconds,
                    end: seconds + 5,
                    spriteUrl: "https://cdn/s.jpg",
                    x: 160,
                    y: 90,
                    w: 160,
                    h: 90,
                };
            },
        });
        const frames = wrapper.findAll("[data-test='chapterFrame']");
        expect(frames).toHaveLength(2);
        // The last chapter runs to the end of the video, not its own end.
        expect(asked).toEqual([30, 180]);
        const style = frames[0]!.attributes("style");
        expect(style).toContain("s.jpg");
        expect(style).toContain("-160px -90px");
    });

    it("numbers each chapter's title", () => {
        const wrapper = mountPanel();
        expect(wrapper.findAll(".lmpl-chapter .lmpl-upnext-title").map((t) => t.text())).toEqual([
            "1. Opening",
            "2. Sermon",
        ]);
    });

    it("keeps the chapter symbol while there are no thumbnails", () => {
        const wrapper = mountPanel();
        expect(wrapper.find("[data-test='chapterFrame']").exists()).toBe(false);
        expect(wrapper.findAll(".lmpl-chapter-tile svg")).toHaveLength(2);
    });
});

describe("BrowsePanel — up next", () => {
    const upNext: PlayerUpNextItem[] = [
        {
            id: "a",
            title: "With a picture",
            imageUrl: "https://img/a.jpg",
            fallbackImageUrl: "/assets/fallback-1.webp",
        },
        { id: "b", title: "Without one", fallbackImageUrl: "/assets/fallback-2.webp" },
    ];
    const pictures = (wrapper: ReturnType<typeof mountPanel>) =>
        wrapper
            .findAll(".lmpl-upnext-thumb")
            .map((thumb) => thumb.find("img").attributes("src") ?? null);

    it("shows the fallback picture for an item that has none of its own", () => {
        // As the strip near the end does: a plain grey tile reads as a picture that failed.
        const wrapper = mountPanel({ upNext, initialTab: "upnext" });
        expect(pictures(wrapper)).toEqual(["https://img/a.jpg", "/assets/fallback-2.webp"]);
    });

    it("falls back when an item's own picture fails to load", async () => {
        const wrapper = mountPanel({ upNext, initialTab: "upnext" });
        await wrapper.findAll(".lmpl-upnext-thumb img")[0]!.trigger("error");
        expect(pictures(wrapper)[0]).toBe("/assets/fallback-1.webp");
    });
});

describe("LuminaryPlayer chapter skips", () => {
    const step = (n: -1 | 1) =>
        document.querySelector<HTMLButtonElement>(`[data-chapter-step="${n}"]`)!;

    it("shows them only with two chapters or more", async () => {
        const w = await mountPlayer({});
        expect(w.find(".lmpl-root").classes()).toContain("lmpl-has-chapter-skip");
        w.unmount();
        const one = await mountPlayer({}, { chapters: CHAPTERS.slice(0, 1), duration: 200 });
        expect(one.find(".lmpl-root").classes()).not.toContain("lmpl-has-chapter-skip");
    });

    it("waits for the length, as the 10 s skips do", async () => {
        const w = await mountPlayer({}, { chapters: CHAPTERS, currentTime: 70, duration: 0 });
        expect(w.find(".lmpl-root").classes()).not.toContain("lmpl-has-chapter-skip");
    });

    it("goes to the next chapter's start", async () => {
        const w = await mountPlayer({}, { chapters: CHAPTERS, currentTime: 10, duration: 200 });
        const media = w.find("hlsjs-video").element as unknown as { currentTime: number };
        expect(step(1).disabled).toBe(false);
        step(1).click();
        expect(media.currentTime).toBe(60);
    });

    it("restarts the chapter when well into it, then steps to the one before on another press", async () => {
        const w = await mountPlayer({});
        const media = w.find("hlsjs-video").element as unknown as { currentTime: number };
        media.currentTime = 70;
        step(-1).click();
        expect(media.currentTime).toBe(60);
        step(-1).click();
        expect(media.currentTime).toBe(0);
    });

    it("disables next in the last chapter", async () => {
        await mountPlayer({});
        await flushPromises();
        expect(step(1).disabled).toBe(true);
        expect(step(-1).disabled).toBe(false);
    });

    it("names the buttons from the messages", async () => {
        await mountPlayer({
            messages: { ...DEFAULT_MESSAGES, previousChapter: "Vorige", nextChapter: "Volgende" },
        });
        expect(step(-1).getAttribute("aria-label")).toBe("Vorige");
        expect(step(1).getAttribute("aria-label")).toBe("Volgende");
    });
});

describe("BrowsePanel — dragged down", () => {
    const panel = (w: VueWrapper) => w.find("[data-test=browsePanel]");
    const at = (clientY: number, extra: Record<string, unknown> = {}) => ({
        pointerId: 1,
        pointerType: "mouse",
        button: 0,
        buttons: 1,
        clientX: 50,
        clientY,
        ...extra,
    });

    it("follows the pointer from its head, and springs back when a lost release leaves only a hover", async () => {
        const w = mountPanel();
        const grip = w.find("[data-test=browseGrip]");
        await grip.trigger("pointerdown", at(100));
        await grip.trigger("pointermove", at(160));
        expect(panel(w).attributes("style")).toContain("translateY(60px)");
        // The button came up somewhere this never heard of: a hover moves nothing.
        await grip.trigger("pointermove", at(140, { buttons: 0 }));
        expect(panel(w).attributes("style") ?? "").not.toContain("translateY");
        await grip.trigger("pointermove", at(200, { buttons: 0 }));
        expect(panel(w).attributes("style") ?? "").not.toContain("translateY");
        expect(w.emitted("close")).toBeUndefined();
    });

    it("slides out and closes when let go past a quarter of its height", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
            const w = mountPanel();
            const grip = w.find("[data-test=browseGrip]");
            await grip.trigger("pointerdown", at(100));
            await grip.trigger("pointermove", at(400));
            await grip.trigger("pointerup", at(400, { buttons: 0 }));
            expect(w.emitted("close")).toBeUndefined();
            vi.advanceTimersByTime(320);
            expect(w.emitted("close")).toHaveLength(1);
        } finally {
            vi.useRealTimers();
        }
    });
});
