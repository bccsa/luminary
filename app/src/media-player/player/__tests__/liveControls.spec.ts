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

// The Video.js elements need a real browser; as inert tags the root's classes are what is tested.
vi.mock("../ui/register", () => ({}));

// jsdom has no media playback; the keep-alive audio pauses on unmount.
HTMLMediaElement.prototype.pause = () => {};
HTMLMediaElement.prototype.play = () => Promise.resolve();

function fakeController(state: Partial<PlayerState>): PlayerControllerApi {
    const current = { ...createInitialState(), ...state };
    return {
        load: vi.fn().mockResolvedValue(undefined),
        destroy: vi.fn(),
        getState: () => current,
        subscribe: () => () => {},
    } as unknown as PlayerControllerApi;
}

let wrapper: VueWrapper | undefined;

async function mountPlayer(state: Partial<PlayerState>, props: Record<string, unknown> = {}) {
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

afterEach(() => {
    wrapper?.unmount();
    wrapper = undefined;
});

describe("LuminaryPlayer on a live stream", () => {
    it("marks itself live, so the timeline gives way to the Live label", async () => {
        const w = await mountPlayer({ live: true, duration: Infinity });
        expect(w.find(".lmpl-root").classes()).toContain("lmpl-is-live");
        expect(w.find(".lmpl-live").text()).toBe("Live");
    });

    it("is not live on an ordinary video", async () => {
        const w = await mountPlayer({ live: false, duration: 200 });
        expect(w.find(".lmpl-root").classes()).not.toContain("lmpl-is-live");
    });

    it("says Live in the host's language", async () => {
        const w = await mountPlayer({ live: true }, { messages: { live: "En direct" } });
        expect(w.find(".lmpl-live").text()).toBe("En direct");
    });
});
