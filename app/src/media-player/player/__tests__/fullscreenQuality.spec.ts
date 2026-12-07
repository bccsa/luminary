import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, flushPromises, type VueWrapper } from "@vue/test-utils";
import {
    createInitialState,
    type PlayerControllerApi,
    type PlayerState,
} from "@luminary-media-converter/player-web";
import LuminaryPlayer from "../components/LuminaryPlayer.vue";
import { installTextTrackListShim } from "./helpers";

installTextTrackListShim();

// The Video.js elements need a real browser; as inert tags the cards' markup is what is tested. The skin's
// radio rows are added by hand below, as its quality group would build them from the engine's levels.
vi.mock("../ui/register", () => ({}));

HTMLMediaElement.prototype.pause = () => {};
HTMLMediaElement.prototype.play = () => Promise.resolve();

const q = (height: number) => ({
    id: String(height),
    height,
    bandwidth: height * 1000,
    label: `${height}p`,
});
const ALL = [720, 480, 360, 240, 144].map(q);

/** A controller whose state the test moves, as the engine's would. */
function fakeController(initial: Partial<PlayerState>) {
    let current: PlayerState = { ...createInitialState(), ...initial } as PlayerState;
    const listeners = new Set<(state: PlayerState) => void>();
    const api = {
        load: vi.fn().mockResolvedValue(undefined),
        destroy: vi.fn(),
        setPlaybackRate: vi.fn(),
        setAngle: vi.fn().mockResolvedValue(undefined),
        getState: () => current,
        subscribe: (listener: (state: PlayerState) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
    const set = (patch: Partial<PlayerState>) => {
        current = { ...current, ...patch };
        for (const listener of listeners) listener(current);
    };
    return { api, set };
}

let wrapper: VueWrapper | undefined;
let controller: ReturnType<typeof fakeController>;

async function mountPlayer(state: Partial<PlayerState>, props: Record<string, unknown> = {}) {
    controller = fakeController(state);
    wrapper = mount(LuminaryPlayer, {
        attachTo: document.body,
        props: {
            source: { masterUrl: "https://x/master.m3u8" },
            createController: () => controller.api as unknown as PlayerControllerApi,
            ...props,
        },
    });
    await flushPromises();
    return wrapper;
}

const root = () => document.querySelector<HTMLElement>(".lmpl-root:not(:empty)")!;
const card = () => document.querySelector<HTMLElement>(".lmpl-card-quality")!;
const group = () => card().querySelector<HTMLElement>("media-quality-radio-group")!;

/** The rows the skin builds from every level the engine has, Auto first, lowest height next. */
async function skinRows(labels: string[]) {
    group()
        .querySelectorAll("media-menu-radio-item")
        .forEach((row) => row.remove());
    for (const label of labels) {
        const row = document.createElement("media-menu-radio-item");
        row.setAttribute("data-rendition", label.startsWith("Auto") ? "auto" : label);
        row.innerHTML = `<span class="lmpl-radio"></span><span><span data-part="label">${label}</span></span>`;
        group().append(row);
    }
    await flushPromises();
}
const shown = () =>
    [...group().querySelectorAll("media-menu-radio-item")]
        .filter((row) => !row.hasAttribute("data-lmpl-capped"))
        .map((row) => row.querySelector('[data-part="label"]')!.textContent);

afterEach(() => {
    wrapper?.unmount();
    wrapper = undefined;
});

describe("the full-screen quality card", () => {
    it("is a menu with the quality group straight under its title, the Data Saver switch after it", async () => {
        await mountPlayer({ qualities: ALL }, { dataSaver: "off" });
        expect(card().localName).toBe("media-menu");
        const content = card().querySelector(".media-menu-content")!;
        expect(
            [...content.children].map((child) => child.localName + "." + child.className),
        ).toEqual([
            "span.lmpl-card-title",
            "media-quality-radio-group.media-menu-radio-group",
            "button.lmpl-card-toggle",
        ]);
        // The skin clones its rows from this template: each has the radio ring and the label part the cap reads.
        const template = group().querySelector("template")!;
        expect(template.content.querySelector("media-menu-radio-item .lmpl-radio")).not.toBeNull();
        expect(
            template.content.querySelector('media-menu-radio-item [data-part="label"]'),
        ).not.toBeNull();
        // The trigger opens this card and no other.
        expect(document.querySelector(".lmpl-opt-quality")!.getAttribute("commandfor")).toBe(
            card().id,
        );
        expect(document.querySelectorAll(`#${card().id}`)).toHaveLength(1);
    });

    it("marks the player as having a choice only with more than one quality, and follows the list", async () => {
        await mountPlayer({ qualities: [] });
        expect(root().classList.contains("lmpl-has-quality-choice")).toBe(false);
        controller.set({ qualities: ALL });
        await flushPromises();
        expect(root().classList.contains("lmpl-has-quality-choice")).toBe(true);
        controller.set({ qualities: [q(144)] });
        await flushPromises();
        expect(root().classList.contains("lmpl-has-quality-choice")).toBe(false);
        controller.set({ qualities: ALL });
        await flushPromises();
        expect(root().classList.contains("lmpl-has-quality-choice")).toBe(true);
    });

    it("shows every row the player offers, Auto included, with no cap", async () => {
        await mountPlayer({ qualities: ALL });
        await skinRows(["Auto (720p)", "144p", "240p", "360p", "480p", "720p"]);
        expect(shown()).toEqual(["Auto (720p)", "144p", "240p", "360p", "480p", "720p"]);
    });

    it("hides the rows above a cap and brings them all back the moment it lifts", async () => {
        await mountPlayer({ qualities: ALL });
        await skinRows(["Auto (720p)", "144p", "240p", "360p", "480p", "720p"]);
        // Data Saver: 360p and below.
        controller.set({ qualities: [360, 240, 144].map(q) });
        await flushPromises();
        expect(shown()).toEqual(["Auto (720p)", "144p", "240p", "360p"]);
        controller.set({ qualities: ALL });
        await flushPromises();
        expect(shown()).toEqual(["Auto (720p)", "144p", "240p", "360p", "480p", "720p"]);
    });

    it("marks rows the skin builds after the cap, and again on every rebuild", async () => {
        await mountPlayer({ qualities: [360, 144].map(q) });
        await skinRows(["Auto", "144p", "360p", "720p"]);
        expect(shown()).toEqual(["Auto", "144p", "360p"]);
        await skinRows(["Auto", "144p", "360p", "720p", "1080p"]);
        expect(shown()).toEqual(["Auto", "144p", "360p"]);
    });

    it("never hides Auto, nor a row whose height cannot be read", async () => {
        await mountPlayer({ qualities: [q(144)] });
        await skinRows(["Auto (144p)", "Audio only", "144p", "720p"]);
        expect(shown()).toEqual(["Auto (144p)", "Audio only", "144p"]);
    });

    it("hides nothing before the player knows its list", async () => {
        await mountPlayer({ qualities: [] });
        await skinRows(["Auto", "144p", "720p"]);
        expect(shown()).toEqual(["Auto", "144p", "720p"]);
    });

    it("keeps its rows when the player goes full screen and back", async () => {
        await mountPlayer({ qualities: ALL });
        await skinRows(["Auto (720p)", "144p", "240p", "360p", "480p", "720p"]);
        const target = root();
        Object.defineProperty(document, "fullscreenElement", {
            configurable: true,
            get: () => target,
        });
        document.dispatchEvent(new Event("fullscreenchange"));
        await flushPromises();
        try {
            expect(root().classList.contains("lmpl-is-fullscreen")).toBe(true);
            expect(root().classList.contains("lmpl-has-quality-choice")).toBe(true);
            expect(shown()).toHaveLength(6);
        } finally {
            Object.defineProperty(document, "fullscreenElement", {
                configurable: true,
                get: () => null,
            });
            document.dispatchEvent(new Event("fullscreenchange"));
            await flushPromises();
        }
        expect(shown()).toHaveLength(6);
    });
});

describe("the quality card's stylesheet", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(`${process.cwd()}/src/media-player/player/styles.css`, "utf8");
    /** Every rule as [selector, body], comments dropped, at-rule wrappers flattened. */
    const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(
        ([, selector, body]) => [selector.replace(/\s+/g, " ").trim(), body] as const,
    );
    const hides = (body: string) => /display:\s*none/.test(body);

    it("hides the quality rows only for a capped row or a player with no choice", () => {
        const hiding = rules
            .filter(
                ([selector, body]) =>
                    hides(body) && /quality-radio-group|media-menu-radio-item/.test(selector),
            )
            .map(([selector]) => selector);
        for (const selector of hiding) {
            for (const part of selector.split(",").map((s) => s.trim())) {
                if (!/quality-radio-group|media-menu-radio-item/.test(part)) continue;
                expect(part, part).toMatch(/data-lmpl-capped|:not\(\.lmpl-has-quality-choice \*\)/);
            }
        }
        // Nothing about full screen hides them.
        expect(hiding.some((selector) => selector.includes("lmpl-is-fullscreen"))).toBe(false);
    });

    it("lets the card grow to the room above its button, not the skin's 224 px", () => {
        const body = rules.find(([selector]) => selector === ".lmpl-root .lmpl-card")?.[1] ?? "";
        expect(body).toMatch(/max-height:\s*var\(--media-menu-available-height/);
        const content =
            rules.find(([selector]) =>
                selector.startsWith(".lmpl-root .lmpl-card .media-menu-content"),
            )?.[1] ?? "";
        expect(content).toMatch(/max-height:\s*var\(--media-menu-available-height/);
    });

    it("lists the highest quality first under Auto", () => {
        const group =
            rules.find(
                ([selector]) => selector === ".lmpl-root .lmpl-card media-quality-radio-group",
            )?.[1] ?? "";
        expect(group).toMatch(/flex-direction:\s*column-reverse/);
        const auto =
            rules.find(([selector]) => selector.includes('[data-rendition="auto"]'))?.[1] ?? "";
        expect(auto).toMatch(/order:\s*1/);
    });

    it("leaves Data Saver out in full screen, and only there", () => {
        const toggleHidden = rules.filter(
            ([selector, body]) => hides(body) && /\.lmpl-card-toggle(?![-\w[])/.test(selector),
        );
        expect(toggleHidden.map(([selector]) => selector)).toEqual([
            ".lmpl-root.lmpl-is-fullscreen .lmpl-card-toggle",
        ]);
    });

    it("keeps the quality button whenever there is a choice or a Data Saver level", () => {
        const button =
            rules.find(
                ([selector, body]) => hides(body) && selector.includes(".lmpl-opt-quality"),
            )?.[0] ?? "";
        expect(button).toContain(
            ".lmpl-opt-quality:not(.lmpl-has-quality-choice *):not(.lmpl-has-data-saver *)",
        );
    });
});

describe("the full-screen speed card", () => {
    const rates = () => [...document.querySelectorAll<HTMLElement>(".lmpl-card-speed [data-rate]")];

    it("offers the now-playing screen's rates, the playing one chosen", async () => {
        await mountPlayer({ playbackRate: 1.5 });
        expect(rates().map((row) => row.dataset.rate)).toEqual([
            "0.75",
            "1",
            "1.25",
            "1.5",
            "1.75",
            "2",
        ]);
        expect(
            rates()
                .filter((row) => row.getAttribute("aria-checked") === "true")
                .map((row) => row.dataset.rate),
        ).toEqual(["1.5"]);
        controller.set({ playbackRate: 1 });
        await flushPromises();
        expect(
            rates()
                .filter((row) => row.getAttribute("aria-checked") === "true")
                .map((row) => row.dataset.rate),
        ).toEqual(["1"]);
    });

    it("sets the rate through the controller", async () => {
        await mountPlayer({});
        rates()
            .find((row) => row.dataset.rate === "1.25")!
            .click();
        expect(controller.api.setPlaybackRate).toHaveBeenCalledWith(1.25);
    });
});
