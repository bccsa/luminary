import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { db } from "luminary-shared";
import type { DownloadEntry } from "@/build-time/contracts/downloads/contract";
import { makeContent } from "../../__tests__/helpers";
import { remainingBytes } from "../../entries";
import { formatBytes } from "../../texts";
import { isStandIn } from "../../content";
import { mediaPlayerItem } from "@/media-player/mediaPlayer";
import DownloadCard from "../DownloadCard.vue";
import { disposeServices, downloaded, request, settle, setupUi } from "./fixtures";

beforeEach(async () => {
    await db.docs.clear();
    mediaPlayerItem.value = null;
});
afterEach(disposeServices);

type Ctx = Awaited<ReturnType<typeof setupUi>>;

function mountCard(ctx: Ctx, entry: DownloadEntry, props: Record<string, unknown> = {}) {
    return mount(DownloadCard, { props: { entry, ...props }, global: ctx.global });
}

const entryOf = (ctx: Ctx, id = "d1") => ctx.service.internals.state.byId(id)!;
const card = (wrapper: ReturnType<typeof mountCard>, part: string) =>
    wrapper.get(`[data-test='download-card-${part}']`);
const actions = (wrapper: ReturnType<typeof mountCard>) =>
    wrapper
        .findAll("[role='group'] button")
        .map((b) => b.attributes("data-test")?.replace("download-card-", ""));

/** Puts the service's copy of d1 into a state the fake engine does not reach by itself. */
function force(ctx: Ctx, patch: Partial<DownloadEntry>) {
    ctx.service.internals.state.applyEntry({ ...entryOf(ctx), ...patch });
    return entryOf(ctx);
}

describe("DownloadCard", () => {
    it("shows the snapshot's title and artwork, the selection, chapters, status and size", async () => {
        const ctx = await setupUi();
        await downloaded(ctx.fake, 1);
        const wrapper = mountCard(ctx, entryOf(ctx));
        await settle();
        expect(wrapper.get("h3").text()).toBe("Item 1");
        expect(card(wrapper, "artwork").attributes("src")).toMatch(/^data:image\/svg\+xml,/);
        expect(card(wrapper, "selection").text()).toContain("Audio · English");
        expect(card(wrapper, "chapters").text()).toBe("3 of 3 chapters");
        expect(card(wrapper, "status").text()).toBe("Downloaded");
        expect(card(wrapper, "size").text()).toBe(formatBytes(32_000_000, "eng"));
        expect(wrapper.find("[data-test='download-card-progress']").exists()).toBe(false);
        expect(wrapper.get("article").attributes("aria-label")).toBe("Item 1");
    });

    it("says no storage place on a device without a card", async () => {
        const ctx = await setupUi();
        await downloaded(ctx.fake, 1);
        const wrapper = mountCard(ctx, entryOf(ctx));
        expect(wrapper.find("[data-test='download-card-volume']").exists()).toBe(false);
    });

    it("says whether the download is on the phone or the SD card, also once the card is out", async () => {
        const ctx = await setupUi({ card: true });
        await downloaded(ctx.fake, 1);
        const wrapper = mountCard(ctx, entryOf(ctx));
        expect(card(wrapper, "volume").text()).toBe("Phone");

        await wrapper.setProps({ entry: force(ctx, { volumeId: "card-1" }) });
        expect(card(wrapper, "volume").text()).toBe("SD card");

        ctx.fake.setMounted("card-1", false);
        await settle();
        expect(card(wrapper, "volume").text()).toBe("SD card");
    });

    it("names the quality of a video download", async () => {
        const ctx = await setupUi();
        await ctx.fake.start(
            request(1, {
                selection: {
                    kind: "video",
                    angleId: "main",
                    qualityId: "720",
                    audioLanguage: "fr",
                },
            }),
        );
        for (let i = 0; i < 4; i++) ctx.fake.tick();
        await settle();
        const wrapper = mountCard(ctx, entryOf(ctx));
        expect(card(wrapper, "selection").text()).toContain("Video · 720p · French");
    });

    it("shows only how far a running download is, in place of what was chosen", async () => {
        const ctx = await setupUi();
        await ctx.fake.start(request(1));
        const wrapper = mountCard(ctx, entryOf(ctx));
        const info = card(wrapper, "info");
        expect(info.text()).toContain("0%");
        expect(info.find("[data-test='download-card-size']").exists()).toBe(true);
        expect(wrapper.find("[data-test='download-card-selection']").exists()).toBe(false);
    });

    it("lays a play mark over every picture, a sound's as well as a video's", async () => {
        const ctx = await setupUi();
        await downloaded(ctx.fake, 1);
        const wrapper = mountCard(ctx, entryOf(ctx));
        await settle();
        expect(wrapper.find("[data-test='download-card-artwork']").exists()).toBe(true);
        expect(wrapper.find("[data-test='download-card-play']").exists()).toBe(true);

        const selection = {
            kind: "video" as const,
            angleId: "main",
            qualityId: "720",
            audioLanguage: "en",
        };
        await wrapper.setProps({ entry: force(ctx, { selection }) });
        await settle();
        expect(wrapper.find("[data-test='download-card-play']").exists()).toBe(true);
    });

    it("manages from the card's corner, and says what the download holds on one line", async () => {
        const ctx = await setupUi();
        await downloaded(ctx.fake, 1);
        const wrapper = mountCard(ctx, entryOf(ctx));
        await settle();
<<<<<<< HEAD
        const remove = card(wrapper, "remove");
        expect(remove.attributes("aria-label")).toBe("Remove");
        expect(remove.text()).toBe("");
=======
        const manage = card(wrapper, "manage");
        expect(manage.classes()).toEqual(expect.arrayContaining(["absolute", "right-1", "top-1"]));
        expect(manage.attributes("aria-label")).toBe("Manage the download of “Item 1”");
        expect(manage.text()).toBe("");
        expect(wrapper.find("[data-test='download-card-remove']").exists()).toBe(false);
>>>>>>> b283ee9066106049b9576b9ec1e6833f33cf2455
        const info = card(wrapper, "info");
        for (const part of ["selection", "chapters", "size", "status"]) {
            expect(info.find(`[data-test='download-card-${part}']`).exists()).toBe(true);
        }
        // The mark says it, so the word is left to screen readers.
        expect(card(wrapper, "status").classes()).toContain("sr-only");
        expect(wrapper.find("[data-test='download-badge']").exists()).toBe(true);

        await wrapper.setProps({ selecting: true });
        expect(wrapper.find("[data-test='download-card-manage']").exists()).toBe(false);
    });

    it("opens the download wizard from the gear, with its stored doc and current selection", async () => {
        const ctx = await setupUi();
        await downloaded(ctx.fake, 1);
        await db.docs.put(makeContent({ _id: "content-1", parentId: "post-1", slug: "item-1" }));
        const wrapper = mountCard(ctx, entryOf(ctx));
        await settle();
        const openSheet = vi.spyOn(ctx.service, "openSheet");
        await card(wrapper, "manage").trigger("click");
        expect(openSheet).toHaveBeenCalledWith(expect.objectContaining({ _id: "content-1" }), {
            context: "downloads",
            selection: entryOf(ctx).selection,
        });
        expect(ctx.deps.play).not.toHaveBeenCalled();
    });

    it("plays the download from the device on a tap anywhere else, without the wizard", async () => {
        const ctx = await setupUi();
        await downloaded(ctx.fake, 1);
        await db.docs.put(makeContent({ _id: "content-1", parentId: "post-1", slug: "item-1" }));
        const wrapper = mountCard(ctx, entryOf(ctx));
        await settle();
        const openSheet = vi.spyOn(ctx.service, "openSheet");
        await card(wrapper, "open").trigger("click");
        await settle();
        expect(ctx.deps.play).toHaveBeenCalledWith(expect.objectContaining({ _id: "content-1" }), {
            audio: true,
        });
        expect(openSheet).not.toHaveBeenCalled();
    });

    it("plays a stand-in when its doc is not on the device", async () => {
        const ctx = await setupUi();
        await downloaded(ctx.fake, 1);
        const wrapper = mountCard(ctx, entryOf(ctx));
        await settle();
        await card(wrapper, "open").trigger("click");
        await settle();
        const content = vi.mocked(ctx.deps.play).mock.calls[0][0];
        expect(content).toMatchObject({ _id: "content-1", parentId: "post-1", title: "Item 1" });
        expect(isStandIn(content)).toBe(true);
    });

    it("keeps the storage place in the bottom row, where a tap still plays", async () => {
        const ctx = await setupUi({ card: true });
        await downloaded(ctx.fake, 1);
        const wrapper = mountCard(ctx, entryOf(ctx));
        await settle();
        const footer = card(wrapper, "footer");
        expect(footer.find("[data-test='download-card-volume']").exists()).toBe(true);
        await footer.trigger("click");
        await settle();
        expect(ctx.deps.play).toHaveBeenCalledTimes(1);

        await wrapper.setProps({ selecting: true });
        await footer.trigger("click");
        expect(wrapper.emitted("toggle")).toHaveLength(1);
        expect(ctx.deps.play).toHaveBeenCalledTimes(1);
    });

    it("opens the wizard on a tap while nothing can be played yet", async () => {
        const ctx = await setupUi();
        await ctx.fake.start(request(1));
        const wrapper = mountCard(ctx, entryOf(ctx));
        await settle();
        const openSheet = vi.spyOn(ctx.service, "openSheet");
        await card(wrapper, "open").trigger("click");
        expect(openSheet).toHaveBeenCalledTimes(1);
        expect(ctx.deps.play).not.toHaveBeenCalled();
    });

    it("shows live progress and its size so far while downloading", async () => {
        const ctx = await setupUi();
        await ctx.fake.start(request(1));
        ctx.fake.tick();
        ctx.fake.tick();
        const wrapper = mountCard(ctx, entryOf(ctx));
        const before = Number(card(wrapper, "progress").attributes("aria-valuenow"));
        ctx.service.internals.state.applyProgress({
            downloadId: "d1",
            bytesDone: 20_000_000,
            bytesTotal: 32_000_000,
            bytesPerSecond: 0,
            units: {},
        });
        await settle();
        expect(Number(card(wrapper, "progress").attributes("aria-valuenow"))).toBe(62);
        expect(before).toBeLessThan(62);
        expect(card(wrapper, "size").text()).toBe(
            `${formatBytes(20_000_000, "eng")} of ${formatBytes(32_000_000, "eng")}`,
        );
        expect(actions(wrapper)).toEqual(["pause", "cancel"]);
    });

    it("re-renders only for its own download's progress", async () => {
        const ctx = await setupUi();
        await ctx.fake.start(request(1));
        await ctx.fake.start(request(2));
        const one = mountCard(ctx, entryOf(ctx, "d1"));
        const two = mountCard(ctx, entryOf(ctx, "d2"));
        // What loads after mount (the artwork, the stored doc) settles first.
        await settle();
        await settle();
        const oneTree = one.vm.$.subTree;
        const twoTree = two.vm.$.subTree;
        ctx.service.internals.state.applyProgress({
            downloadId: "d1",
            bytesDone: 10_000_000,
            bytesTotal: 32_000_000,
            bytesPerSecond: 0,
            units: {},
        });
        await settle();
        // Compared as booleans: a failing vnode comparison would print the whole tree.
        expect(one.vm.$.subTree === oneTree).toBe(false);
        expect(two.vm.$.subTree === twoTree).toBe(true);
    });

    it("pauses, stops and resumes through the service", async () => {
        const ctx = await setupUi();
        await ctx.fake.start(request(1));
        const wrapper = mountCard(ctx, entryOf(ctx));
        const pause = vi.spyOn(ctx.service, "pause");
        const cancel = vi.spyOn(ctx.service, "cancel");
        const resume = vi.spyOn(ctx.service, "resume");
        await card(wrapper, "pause").trigger("click");
        await settle();
        expect(pause).toHaveBeenCalledWith("d1");
        await wrapper.setProps({ entry: entryOf(ctx) });
        expect(card(wrapper, "status").text()).toBe("Paused");
<<<<<<< HEAD
        expect(actions(wrapper)).toEqual(["resume", "cancel", "remove"]);
        expect(wrapper.get("[role='group']").classes()).toEqual(
            expect.arrayContaining(["absolute", "right-1", "top-1"]),
        );
        expect(card(wrapper, "resume").text()).toBe("");
        expect(card(wrapper, "resume").attributes("aria-label")).toBe("Resume");
        expect(card(wrapper, "remove").text()).toBe("");
=======
        expect(actions(wrapper)).toEqual(["resume", "cancel"]);
>>>>>>> b283ee9066106049b9576b9ec1e6833f33cf2455
        await card(wrapper, "resume").trigger("click");
        await settle();
        expect(resume).toHaveBeenCalledWith("d1", { meteredConsent: false });
        await card(wrapper, "cancel").trigger("click");
        await settle();
        expect(cancel).toHaveBeenCalledWith("d1");
    });

    it("asks the mobile-data question before resuming on a metered network", async () => {
        const ctx = await setupUi({ network: { metered: true } });
        await ctx.fake.start(request(1));
        await ctx.fake.pause("d1");
        await settle();
        const wrapper = mountCard(ctx, entryOf(ctx));
        const resume = vi.spyOn(ctx.service, "resume");
        await card(wrapper, "resume").trigger("click");
        expect(resume).not.toHaveBeenCalled();
        const entry = entryOf(ctx);
        const remaining = remainingBytes(entry, ctx.service.progress.value.get("d1"));
        expect(wrapper.text()).toContain(`This may use about ${formatBytes(remaining, "eng")}.`);
        await wrapper.get("[data-test='modal-primary-button']").trigger("click");
        expect(resume).toHaveBeenCalledWith("d1", { meteredConsent: true });
    });

    it("offers mobile data to a download waiting for Wi-Fi, after the question", async () => {
        const ctx = await setupUi({ network: { metered: true } });
        await ctx.fake.start(request(1));
        ctx.fake.tick();
        await settle();
        const wrapper = mountCard(ctx, entryOf(ctx));
        expect(card(wrapper, "status").text()).toBe("Waiting for Wi-Fi");
        expect(card(wrapper, "attention").text()).toContain("You can use mobile data instead.");
        const resume = vi.spyOn(ctx.service, "resume");
        await card(wrapper, "useMobileData").trigger("click");
        await wrapper.get("[data-test='modal-primary-button']").trigger("click");
        expect(resume).toHaveBeenCalledWith("d1", { meteredConsent: true });
    });

    it("marks the download the player is playing", async () => {
        const ctx = await setupUi();
        await downloaded(ctx.fake, 1);
        const wrapper = mountCard(ctx, entryOf(ctx), { playing: true });
        expect(card(wrapper, "playing").text()).toBe("Playing");
    });

    it("offers no button on a partial download, which the wizard manages", async () => {
        const ctx = await setupUi();
        await ctx.fake.start(request(1, { chapterIndices: [0] }));
        for (let i = 0; i < 3; i++) ctx.fake.tick();
        await db.docs.put(makeContent({ _id: "content-1", slug: "item-1" }));
        const wrapper = mountCard(ctx, entryOf(ctx));
        await settle();
        expect(card(wrapper, "chapters").text()).toBe("1 of 3 chapters");
        expect(actions(wrapper)).toEqual([]);
    });

    describe("a download that needs attention", () => {
        async function attention(patch: Partial<DownloadEntry>, options = {}) {
            const ctx = await setupUi(options);
            await ctx.fake.start(request(1));
            const wrapper = mountCard(ctx, force(ctx, patch));
            await settle();
            return { ctx, wrapper };
        }

        it("floats the explanation in a bubble opened by the Details button", async () => {
            const { wrapper } = await attention({ status: "paused", reason: "no-space" });
            const toggle = card(wrapper, "attention-toggle");
            const trigger = wrapper.get("[aria-haspopup]");
            const bubble = () => card(wrapper, "attention").element.parentElement!;
            expect(toggle.text()).toContain("Details");
            expect(trigger.attributes("aria-expanded")).toBe("false");
            expect(bubble().style.display).toBe("none");
            await toggle.trigger("click");
            expect(trigger.attributes("aria-expanded")).toBe("true");
            expect(bubble().style.display).not.toBe("none");
        });

        it("no space: says to free space, and resumes", async () => {
            const { wrapper } = await attention({ status: "paused", reason: "no-space" });
            expect(card(wrapper, "status").text()).toBe("Paused: not enough space");
            expect(card(wrapper, "attention").text()).toContain("Free up space, then resume.");
            expect(actions(wrapper)).toEqual(["resume", "cancel"]);
        });

        it("interrupted: says so, and resumes", async () => {
            const { wrapper } = await attention({ status: "paused", reason: "interrupted" });
            expect(card(wrapper, "attention").text()).toContain("The download was interrupted.");
            expect(actions(wrapper)).toEqual(["resume", "cancel"]);
        });

        it("key missing: asks for the key again through a re-check", async () => {
            const { ctx, wrapper } = await attention({ key: "missing" });
            expect(card(wrapper, "attention").text()).toContain("needs its key again");
            expect(card(wrapper, "fetchKey").text()).toBe("Fetch key again");
            const recheck = vi.spyOn(ctx.service.lifecycle, "recheck");
            await card(wrapper, "fetchKey").trigger("click");
            expect(recheck).toHaveBeenCalled();
        });

        it("failed with its key missing: names the key fetch and the retry apart", async () => {
            const { wrapper } = await attention({
                status: "failed",
                reason: "integrity",
                key: "missing",
            });
            expect(actions(wrapper).slice(0, 2)).toEqual(["fetchKey", "retry"]);
            expect(card(wrapper, "fetchKey").text()).toBe("Fetch key again");
            expect(card(wrapper, "retry").text()).toBe("Try again");
        });

        it("card not inserted: says to insert it, and offers no button", async () => {
            const ctx = await setupUi({ card: true });
            await ctx.fake.start(request(1, { volumeId: "card-1" }));
            ctx.fake.setMounted("card-1", false);
            await settle();
            const wrapper = mountCard(ctx, entryOf(ctx));
            expect(card(wrapper, "attention").text()).toContain("is not inserted");
            expect(actions(wrapper)).toEqual([]);
        });

        it("failed: says why, and retries with the question on mobile data", async () => {
            const { ctx, wrapper } = await attention(
                { status: "failed", reason: "integrity" },
                { network: { metered: true } },
            );
            expect(card(wrapper, "status").text()).toBe("Download failed");
            expect(card(wrapper, "attention").text()).toContain("damaged");
            const resume = vi.spyOn(ctx.service, "resume");
            await card(wrapper, "retry").trigger("click");
            await wrapper.get("[data-test='modal-primary-button']").trigger("click");
            expect(resume).toHaveBeenCalledWith("d1", { meteredConsent: true });
        });

        it("revoked: says why and what restores it, and offers no button", async () => {
            const { wrapper } = await attention({
                status: "revoked",
                reason: "access",
                key: "shredded",
            });
            expect(card(wrapper, "status").text()).toBe("Not available to you");
            expect(card(wrapper, "attention").text()).toContain(
                "It becomes playable again if your access returns.",
            );
            expect(actions(wrapper)).toEqual([]);
            expect(wrapper.find("[data-test='download-card-progress']").exists()).toBe(false);
            expect(wrapper.get("[data-test='download-badge']").attributes("data-state")).toBe(
                "attention",
            );
        });

        it("waiting for Wi-Fi: explains it without any red, and offers mobile data", async () => {
            const { wrapper } = await attention({ status: "waiting", reason: "metered" });
            // Something is still to fetch, so this is not a refresh shown as downloaded.
            expect(card(wrapper, "status").text()).toBe("Waiting for Wi-Fi");
            expect(card(wrapper, "attention").text()).toContain("You can use mobile data");
            expect(card(wrapper, "attention").classes()).not.toContain("text-red-700");
            expect(card(wrapper, "attention").find("svg").exists()).toBe(false);
            expect(actions(wrapper)).toContain("useMobileData");
        });
    });

    it("selects instead of playing while the list is choosing", async () => {
        const ctx = await setupUi();
        await downloaded(ctx.fake, 1);
        const wrapper = mountCard(ctx, entryOf(ctx), { selecting: true, selected: false });
        const openSheet = vi.spyOn(ctx.service, "openSheet");
        expect(wrapper.find("[role='group']").exists()).toBe(false);
        const box = card(wrapper, "select");
        expect(box.attributes("aria-label")).toBe("Select “Item 1”");
        await box.setValue(true);
        expect(wrapper.emitted("toggle")).toHaveLength(1);
        await card(wrapper, "open").trigger("click");
        expect(openSheet).not.toHaveBeenCalled();
        expect(ctx.deps.play).not.toHaveBeenCalled();
    });
});
