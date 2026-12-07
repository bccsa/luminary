import { afterEach, describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { formatBytes } from "../../texts";
import StorageCard from "../StorageCard.vue";
import { disposeServices, downloaded, settle, setupUi } from "./fixtures";

afterEach(disposeServices);

const MB = 1_000_000;
const summary = (used: number, free: number) =>
    `${formatBytes(used, "eng")} in downloads · ${formatBytes(free, "eng")} free`;

describe("StorageCard", () => {
    it("shows one line for the device without a card, with what downloads take and what is free", async () => {
        const ctx = await setupUi();
        await downloaded(ctx.fake, 1);
        await ctx.service.refreshStorage();
        const wrapper = mount(StorageCard, { global: ctx.global });
        expect(wrapper.get("section").attributes("aria-label")).toBe("Storage");
        const line = wrapper.get("[data-test='downloads-storage-internal']");
        expect(line.text()).toContain("This device");
        expect(line.text()).toContain(summary(32 * MB, 8_000 * MB - 32 * MB));
        // 32 MB of 64 GB is under one percent, and still shows.
        expect(line.get("[data-test='downloads-storage-bar']").attributes("style")).toContain(
            "width: 1%",
        );
        expect(wrapper.find("[data-test='downloads-storage-card-1']").exists()).toBe(false);
    });

    it("shows the phone and the SD card while a card is there", async () => {
        const ctx = await setupUi({ card: true });
        const wrapper = mount(StorageCard, { global: ctx.global });
        const phone = wrapper.get("[data-test='downloads-storage-internal']");
        expect(phone.text()).toContain("Phone");
        expect(phone.get("[data-test='downloads-storage-bar']").attributes("style")).toContain(
            "width: 0%",
        );
        const card = wrapper.get("[data-test='downloads-storage-card-1']");
        expect(card.text()).toContain("SD card");
        expect(card.text()).toContain(summary(0, 20_000 * MB));
    });

    it("drops the line of a card that goes out holding nothing", async () => {
        const ctx = await setupUi({ card: true });
        const wrapper = mount(StorageCard, { global: ctx.global });
        ctx.fake.setMounted("card-1", false);
        await settle();
        expect(wrapper.find("[data-test='downloads-storage-card-1']").exists()).toBe(false);
    });

    it("says how many downloads are on a card that is out", async () => {
        const ctx = await setupUi({ card: true });
        await ctx.service.setPreferredVolume("card-1");
        await downloaded(ctx.fake, 1);
        const state = ctx.service.internals.state;
        state.applyEntry({ ...state.byId("d1")!, volumeId: "card-1" });
        const wrapper = mount(StorageCard, { global: ctx.global });
        ctx.fake.setMounted("card-1", false);
        await settle();
        const card = wrapper.get("[data-test='downloads-storage-card-1']");
        expect(card.text()).toBe("SD card not inserted · Downloads on it: 1");
        expect(card.find("[data-test='downloads-storage-bar']").exists()).toBe(false);
    });
});
