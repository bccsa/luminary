import "fake-indexeddb/auto";
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { setActivePinia } from "pinia";
import { createTestingPinia } from "@pinia/testing";
import { mockEnglishContentDto, mockLanguageDtoEng } from "@/tests/mockdata";
import { db, type ContentDto } from "luminary-shared";
import waitForExpect from "wait-for-expect";
import { appLanguageIdsAsRef } from "@/globalConfig";
import { recordUserActivity } from "@/userActivity/store";
import ActivityLiked from "../ActivityLiked.vue";

vi.mock("vue-router");
vi.mock("@/router", () => ({
    default: {},
    getRouteHistory: () => ({ value: [] }),
    markInternalNavigation: vi.fn(),
    isExternalNavigation: vi.fn(),
}));
vi.mock("vue-i18n", () => ({
    useI18n: () => ({
        t: (key: string) => (mockLanguageDtoEng.translations as Record<string, string>)[key] || key,
    }),
}));

describe("ActivityLiked", () => {
    beforeEach(async () => {
        // Clearing the database before populating it helps prevent some sequencing issues causing the first to fail.
        await db.docs.clear();
        await db.localChanges.clear();

        appLanguageIdsAsRef.value.unshift(mockLanguageDtoEng._id);

        await db.docs.bulkPut([mockEnglishContentDto]);
        await db.userActivity.clear();

        setActivePinia(createTestingPinia());
    });

    afterEach(async () => {
        await db.docs.clear();
    });

    it("displays liked content", async () => {
        await recordUserActivity({ type: "liked", parentId: mockEnglishContentDto.parentId });

        const wrapper = mount(ActivityLiked);

        await waitForExpect(() => {
            expect(wrapper.text()).toContain(mockEnglishContentDto.title);
        });
    });

    it("marks a liked card with its heart", async () => {
        await recordUserActivity({ type: "liked", parentId: mockEnglishContentDto.parentId });

        const wrapper = mount(ActivityLiked);

        await waitForExpect(() => {
            expect(wrapper.find("[data-test=activity-liked-icon]").exists()).toBe(true);
        });
    });

    it("resolves saved liked activity after its original parent has been removed", async () => {
        const moved: ContentDto = {
            ...mockEnglishContentDto,
            previousParentIds: ["removed-orphan"],
        };
        await db.docs.put(moved);
        await recordUserActivity({ type: "liked", parentId: "removed-orphan" });
        await recordUserActivity({ type: "liked", parentId: moved.parentId });
        const wrapper = mount(ActivityLiked);
        await waitForExpect(() => {
            expect(wrapper.text()).toContain(mockEnglishContentDto.title);
            expect(wrapper.findAllComponents({ name: "ActivityCard" })).toHaveLength(1);
        });
        wrapper.unmount();
    });

    it("displays a message when nothing is liked", async () => {
        await db.userActivity.clear();
        const wrapper = mount(ActivityLiked);

        await waitForExpect(() => {
            expect(wrapper.text()).toContain("Posts you like will show up here.");
        });
    });
});
