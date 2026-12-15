import "fake-indexeddb/auto";
import { describe, it, expect, vi, afterEach, beforeEach, beforeAll } from "vitest";
import { mount } from "@vue/test-utils";
import GroupOverview from "./GroupOverview.vue";
import GroupDisplayCard from "./GroupDisplayCard.vue";
import { createTestingPinia } from "@pinia/testing";
import { setActivePinia } from "pinia";
import express from "express";
import {
    mockGroupDtoPublicContent,
    mockGroupDtoPublicEditors,
    mockGroupDtoPublicUsers,
    mockGroupDtoSuperAdmins,
    superAdminAccessMap,
} from "@/tests/mockdata";
import { accessMap, getRest, initConfig, isConnected, db } from "luminary-shared";
import waitForExpect from "wait-for-expect";
import { ref } from "vue";

vi.mock("vue-router", async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...(actual as any),
        useRouter: () => ({
            push: vi.fn(),
            currentRoute: ref({ name: "edit" }),
        }),
    };
});

vi.mock("@/auth", async () => (await import("@/tests/mockAuth")).createAuthMock());
// ============================
// Mock api
// ============================
const app = express();

const randomPort = () => {
    const minPort = 1024;
    const maxPort = 65535;
    return Math.floor(Math.random() * (maxPort - minPort + 1)) + minPort;
};

// Ensure port is randomly generated so it doesn't break when the same test is also run somewhere else
// in github actions
const port = randomPort();

app.listen(port, () => {
    console.log(`Mock api running on port ${port}.`);
});

describe("GroupOverview", () => {
    beforeAll(async () => {
        accessMap.value = superAdminAccessMap;
        initConfig({
            cms: true,
            docsIndex:
                "type, parentId, updatedTimeUtc, slug, language, docType, redirect, [parentId+type], [parentId+parentType], [type+tagType], publishDate, expiryDate, [type+language+status+parentPinned], [type+language+status], [type+postType], [type+docType], title, parentPinned",
            apiUrl: `http://localhost:${port}`,
        });

        // Reset the rest api client to use the new config
        getRest({ reset: true });

        window.innerWidth = 1600; // Set a width greater than 1500px to trigger desktop view
        window.dispatchEvent(new Event("resize"));
    });

    beforeEach(async () => {
        setActivePinia(createTestingPinia());
        await db.bulkPut([
            mockGroupDtoPublicContent,
            mockGroupDtoPublicUsers,
            mockGroupDtoPublicEditors,
            mockGroupDtoSuperAdmins,
        ]);
        await db.localChanges.clear();
        isConnected.value = true; // Simulate a connected state
    });

    afterEach(async () => {
        await db.docs.clear();
        await db.localChanges.clear();
        vi.clearAllMocks();
    });

    it("displays all groups", async () => {
        isConnected.value = true;
        const wrapper = mount(GroupOverview);

        await waitForExpect(() => {
            expect(wrapper.text()).toContain("Public Content");
            expect(wrapper.text()).toContain("Public Users");
            expect(wrapper.text()).toContain("Public Editors");
            expect(wrapper.text()).toContain("Super Admins");
        });
    });

    it("filters the list by doc type and permission", async () => {
        sessionStorage.setItem(
            "queryOptions_group_overview",
            JSON.stringify({ filterDocTypes: ["redirect"], filterPermissions: ["translate"] }),
        );
        const wrapper = mount(GroupOverview);

        await waitForExpect(() => {
            expect(wrapper.text()).toContain("No groups found");
            expect(wrapper.text()).not.toContain("Super Admins");
        });
        sessionStorage.clear();
    });

    it("lists groups reached only through inherited access", async () => {
        const g = (_id: string, name: string, acl: unknown[]) => ({
            _id,
            type: "group",
            name,
            acl,
            updatedTimeUtc: 1,
        });
        await db.docs.clear();
        await db.bulkPut([
            g("grp-p", "Accessor P", []),
            g("grp-g", "Via G", [{ groupId: "grp-p", type: "tag", permission: ["view"] }]),
            // Post-only onward entry: p still inherits Tag view on h
            g("grp-h", "Inherited H", [{ groupId: "grp-g", type: "post", permission: ["view"] }]),
        ] as any);
        sessionStorage.setItem(
            "queryOptions_group_overview",
            JSON.stringify({ filterDocTypes: ["tag"], filterPermissions: ["view"] }),
        );
        const wrapper = mount(GroupOverview);

        await waitForExpect(() => {
            const cards = wrapper
                .findAllComponents(GroupDisplayCard)
                .map((c) => (c.props("group") as { name: string }).name);
            expect(cards.sort()).toEqual(["Inherited H", "Via G"]);
        });
        sessionStorage.clear();
    });

    it("keeps non-matching groups in the graph and leaves the filter to the page header", async () => {
        sessionStorage.setItem(
            "queryOptions_group_overview",
            JSON.stringify({ filterDocTypes: ["redirect"], filterPermissions: ["translate"] }),
        );
        vi.stubGlobal(
            "ResizeObserver",
            class {
                observe() {}
                unobserve() {}
                disconnect() {}
            },
        );
        const wrapper = mount(GroupOverview);
        await waitForExpect(() => expect(wrapper.text()).toContain("No groups found"));

        await wrapper.find('button[aria-label="Show visualisation"]').trigger("click");

        await waitForExpect(() => {
            expect(wrapper.find('[data-test="graph-acl-filter"]').exists()).toBe(false);
            expect(wrapper.find('[data-test="filter-doc-types"]').exists()).toBe(true);
            expect(wrapper.find('[data-test="graph-empty-state"]').exists()).toBe(false);
            expect(wrapper.text()).toContain("Super Admins");
        });
        wrapper.unmount();
        vi.unstubAllGlobals();
        sessionStorage.clear();
    });

    it("applies the search to the graph and shows an empty state when nothing matches", async () => {
        sessionStorage.setItem(
            "queryOptions_group_overview",
            JSON.stringify({ search: "no such group" }),
        );
        // VueFlow measures its pane with ResizeObserver, which jsdom lacks
        vi.stubGlobal(
            "ResizeObserver",
            class {
                observe() {}
                unobserve() {}
                disconnect() {}
            },
        );
        const wrapper = mount(GroupOverview);
        await waitForExpect(() => expect(wrapper.text()).toContain("No groups found"));

        await wrapper.find('button[aria-label="Show visualisation"]').trigger("click");

        await waitForExpect(() => {
            expect(wrapper.find('[data-test="graph-empty-state"]').exists()).toBe(true);
        });
        wrapper.unmount();
        vi.unstubAllGlobals();
        sessionStorage.clear();
    });

    it("can create a new group", async () => {
        const wrapper = mount(GroupOverview);

        await waitForExpect(() => {
            expect(wrapper.text()).toContain("Create group");
        });

        await wrapper.find('button[data-test="createGroupButton"]').trigger("click");

        await waitForExpect(() => {
            expect(wrapper.text()).toContain("New group");
        });
    });

    it("loads groups from the local database", async () => {
        const wrapper = mount(GroupOverview);

        await waitForExpect(() => {
            expect(wrapper.text()).toContain("Public Content");
            expect(wrapper.text()).toContain("Super Admins");
        });
    });

    it("hides create button when user lacks Group Assign permission", async () => {
        accessMap.value = {};
        const wrapper = mount(GroupOverview);

        await wrapper.vm.$nextTick();
        expect(wrapper.find('[data-test="createGroupButton"]').exists()).toBe(false);

        // Restore for other tests
        accessMap.value = superAdminAccessMap;
    });

    it("shows create button when user has Assign permission", async () => {
        const wrapper = mount(GroupOverview);

        await waitForExpect(() => {
            expect(wrapper.find('[data-test="createGroupButton"]').exists()).toBe(true);
        });
    });

    it("renders ConfirmBeforeLeavingModal", async () => {
        const wrapper = mount(GroupOverview);

        await waitForExpect(() => {
            expect(wrapper.text()).toContain("Public Content");
        });

        // ConfirmBeforeLeavingModal should be present in the DOM
        const confirmModal = wrapper.findComponent({ name: "ConfirmBeforeLeavingModal" });
        expect(confirmModal.exists()).toBe(true);
    });
});
