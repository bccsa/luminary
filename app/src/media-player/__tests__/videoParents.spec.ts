import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const KEY = "luminary:video-parents";

/** A fresh copy of the module, which reads the device's store as it loads. */
const load = () => import("../videoParents");

beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe("videoParents", () => {
    it("counts an item never seen as having no picture", async () => {
        const { hasVideo } = await load();
        expect(hasVideo("post-1")).toBe(false);
        expect(hasVideo(undefined)).toBe(false);
    });

    it("answers what was last seen, either way", async () => {
        const { hasVideo, rememberHasVideo } = await load();
        rememberHasVideo("post-1", true);
        rememberHasVideo("post-2", false);
        expect(hasVideo("post-1")).toBe(true);
        expect(hasVideo("post-2")).toBe(false);

        rememberHasVideo("post-1", false);
        expect(hasVideo("post-1")).toBe(false);
    });

    it("keeps the answers on the device, for the next launch offline", async () => {
        (await load()).rememberHasVideo("post-1", true);
        expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ "post-1": true });

        vi.resetModules();
        expect((await load()).hasVideo("post-1")).toBe(true);
    });

    it("writes nothing when the answer is the one already kept", async () => {
        const { rememberHasVideo } = await load();
        rememberHasVideo("post-1", true);
        const setItem = vi.spyOn(Storage.prototype, "setItem");
        rememberHasVideo("post-1", true);
        expect(setItem).not.toHaveBeenCalled();
    });

    it("starts empty over a store it cannot read", async () => {
        localStorage.setItem(KEY, "{not json");
        const { hasVideo, rememberHasVideo } = await load();
        expect(hasVideo("post-1")).toBe(false);
        rememberHasVideo("post-1", true);
        expect(hasVideo("post-1")).toBe(true);
    });

    it("keeps the answer for the session when the store refuses it", async () => {
        const { hasVideo, rememberHasVideo } = await load();
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new Error("QuotaExceededError");
        });
        expect(() => rememberHasVideo("post-1", true)).not.toThrow();
        expect(hasVideo("post-1")).toBe(true);
    });
});
