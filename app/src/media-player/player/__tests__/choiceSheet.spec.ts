import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import ChoiceSheet, { type ChoiceSheetRow } from "../components/ChoiceSheet.vue";

const ROWS: ChoiceSheetRow[] = [
    { label: "Autoplay", checked: true, toggle: true },
    {
        label: "Everything in this category",
        checked: true,
        detail: "Streams what is not downloaded",
    },
    { label: "Downloaded only", checked: false },
];

const mountSheet = (rows = ROWS) => mount(ChoiceSheet, { props: { title: "Autoplay", rows } });

describe("ChoiceSheet", () => {
    it("carries the switch named as the sheet in its header, and the other rows as radios", () => {
        const wrapper = mountSheet();
        expect(wrapper.find(".lmpl-choice-title").text()).toBe("Autoplay");
        expect(wrapper.get('[data-test="choiceSheetSwitch"]').attributes("aria-checked")).toBe(
            "true",
        );
        const rows = wrapper.findAll('[data-test="choiceSheetRow"]');
        expect(rows.map((row) => row.find(".lmpl-choice-label").text())).toEqual([
            "Everything in this category",
            "Downloaded only",
        ]);
        expect(rows[0]!.attributes("aria-checked")).toBe("true");
        expect(rows[0]!.find(".lmpl-choice-detail").text()).toBe("Streams what is not downloaded");
    });

    it("flips the switch and stays open", async () => {
        const wrapper = mountSheet();
        await wrapper.get('[data-test="choiceSheetSwitch"]').trigger("click");
        expect(wrapper.emitted("pick")).toEqual([[0]]);
        expect(wrapper.emitted("close")).toBeUndefined();
    });

    it("closes on a radio pick, as the native sheet does", async () => {
        const wrapper = mountSheet();
        await wrapper.findAll('[data-test="choiceSheetRow"]')[1]!.trigger("click");
        expect(wrapper.emitted("pick")).toEqual([[2]]);
        expect(wrapper.emitted("close")).toHaveLength(1);
    });

    it("takes no pick on a locked row", async () => {
        const wrapper = mountSheet(
            ROWS.map((row, i) => (i > 0 ? { ...row, enabled: false } : row)),
        );
        const row = wrapper.findAll('[data-test="choiceSheetRow"]')[1]!;
        expect(row.attributes("disabled")).toBeDefined();
        await row.trigger("click");
        expect(wrapper.emitted("pick")).toBeUndefined();
    });

    it("closes on Escape and on the scrim", async () => {
        const wrapper = mountSheet();
        await wrapper.get('[data-test="choiceSheet"]').trigger("keydown", { key: "Escape" });
        await wrapper.get('[data-test="choiceSheetScrim"]').trigger("click");
        expect(wrapper.emitted("close")).toHaveLength(2);
    });
});
