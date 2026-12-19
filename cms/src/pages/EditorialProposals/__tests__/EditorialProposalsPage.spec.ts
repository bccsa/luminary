import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { reactive, ref } from "vue";
import EditorialProposalsPage from "../EditorialProposalsPage.vue";

const route = reactive({ params: { id: "proposal-1" } });
const connected = ref(true);
const permissions = ref({});
const api = {
    listEditorialProposals: vi.fn(),
    getEditorialProposal: vi.fn(),
    reviewEditorialProposal: vi.fn(),
};
vi.mock("luminary-shared", () => ({
    getRest: () => api,
    get isConnected() {
        return connected;
    },
    get accessMap() {
        return permissions;
    },
}));
vi.mock("vue-router", () => ({
    useRoute: () => route,
    RouterLink: { template: "<a><slot /></a>" },
}));
vi.mock("@/components/BasePage.vue", () => ({ default: { template: "<main><slot /></main>" } }));
vi.mock("@/components/button/LButton.vue", () => ({
    default: { props: ["disabled"], template: '<button :disabled="disabled"><slot /></button>' },
}));

const proposal = (extra = {}) => ({
    id: "proposal-1",
    targetId: "content-1",
    parentId: "post-1",
    language: "lang-en",
    languageName: "English",
    languageCode: "en",
    postType: "blog",
    title: "An article",
    createdBy: "editor-1",
    createdTimeUtc: 1000,
    status: "pending",
    applied: false,
    stale: false,
    canApply: true,
    canReject: true,
    reviewVersion: "version-1",
    reason: "Make the heading clearer",
    changedCharacters: 10,
    impact: "draft",
    nextStep: "Review the proposal",
    changes: { title: { before: "Old title", after: "Clear title" } },
    ...extra,
});

describe("Article proposal review", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        connected.value = true;
        permissions.value = {};
        route.params.id = "proposal-1";
        api.listEditorialProposals.mockResolvedValue({ proposals: [proposal()] });
        api.getEditorialProposal.mockResolvedValue(proposal());
        api.reviewEditorialProposal.mockResolvedValue(
            proposal({ status: "applied", applied: true }),
        );
    });

    it("shows before and after and requires confirmation before applying", async () => {
        const wrapper = mount(EditorialProposalsPage);
        await flushPromises();
        expect(wrapper.text()).toContain("Old title");
        expect(wrapper.text()).toContain("Clear title");
        expect(wrapper.get('[data-test="apply-proposal"]').attributes("disabled")).toBeDefined();
        await wrapper.get('[data-test="confirm-proposal"]').setValue(true);
        await wrapper.get('[data-test="apply-proposal"]').trigger("click");
        await flushPromises();
        expect(api.reviewEditorialProposal).toHaveBeenCalledWith(
            "proposal-1",
            "version-1",
            "apply",
            "",
        );
        expect(wrapper.text()).toContain("The proposal was approved and the article was updated");
        wrapper.unmount();
    });

    it("shows the regrouping settings and requires separate consent for conditional source removal", async () => {
        const regroup = {
            destinationId: "post-english",
            referenceId: "content-en",
            sourceTitle: "Un article",
            referenceTitle: "An article",
            source: {
                id: "post-orphan",
                groups: ["private"],
                tags: [],
                layout: { verticalTiles: false },
            },
            destination: {
                id: "post-english",
                groups: ["public"],
                tags: ["topic"],
                layout: { verticalTiles: true },
            },
            deleteEmptySource: true,
            sharedImageChanges: true,
        };
        api.getEditorialProposal.mockResolvedValue(
            proposal({ kind: "regroup_translation", regroup, changes: {} }),
        );
        api.reviewEditorialProposal.mockResolvedValue(
            proposal({
                kind: "regroup_translation",
                regroup: {
                    ...regroup,
                    cleanup: "retained",
                    cleanupReason: "Other records still refer to the old article.",
                },
                applied: true,
                status: "applied",
            }),
        );
        const wrapper = mount(EditorialProposalsPage);
        await flushPromises();
        expect(wrapper.get('[data-test="regroup-plan"]').text()).toContain("Un article");
        expect(wrapper.text()).toContain("An article");
        expect(wrapper.text()).toContain("Vertical tiles");
        expect(wrapper.text()).toContain("inherit different article images");
        await wrapper.get('[data-test="confirm-proposal"]').setValue(true);
        expect(wrapper.get('[data-test="apply-proposal"]').attributes("disabled")).toBeDefined();
        await wrapper.get('[data-test="confirm-regroup-cleanup"]').setValue(true);
        await wrapper.get('[data-test="apply-proposal"]').trigger("click");
        await flushPromises();
        expect(api.reviewEditorialProposal).toHaveBeenCalledWith(
            "proposal-1",
            "version-1",
            "apply",
            "",
            true,
        );
        expect(wrapper.text()).toContain("Other records still refer to the old article");
        wrapper.unmount();
    });

    it("requires a reason for rejection and displays the server's error", async () => {
        api.reviewEditorialProposal.mockRejectedValue(
            new Error("Another editor changed this proposal. Reload it before reviewing."),
        );
        const wrapper = mount(EditorialProposalsPage);
        await flushPromises();
        expect(wrapper.get('[data-test="reject-proposal"]').attributes("disabled")).toBeDefined();
        await wrapper.get("textarea").setValue("Keep the original wording");
        await wrapper.get('[data-test="reject-proposal"]').trigger("click");
        await flushPromises();
        expect(api.reviewEditorialProposal).toHaveBeenCalledWith(
            "proposal-1",
            "version-1",
            "reject",
            "Keep the original wording",
        );
        expect(wrapper.text()).toContain("Another editor changed this proposal");
        wrapper.unmount();
    });

    it("does not offer approval for an outdated proposal", async () => {
        api.getEditorialProposal.mockResolvedValue(proposal({ stale: true, canApply: false }));
        const wrapper = mount(EditorialProposalsPage);
        await flushPromises();
        expect(wrapper.text()).toContain("article changed after this proposal");
        expect(wrapper.find('[data-test="apply-proposal"]').exists()).toBe(false);
        expect(wrapper.find('[data-test="reject-proposal"]').exists()).toBe(true);
        wrapper.unmount();
    });

    it("loads every text page before showing approval and never executes article HTML", async () => {
        let finish!: (value: any) => void;
        api.getEditorialProposal.mockImplementation((_id: string, page = 0) =>
            page === 0
                ? Promise.resolve(
                      proposal({
                          text: {
                              page: 0,
                              totalPages: 2,
                              before: "<p>Old ",
                              after: '<p onclick="alert(1)">New ',
                          },
                      }),
                  )
                : new Promise((resolve) => {
                      finish = resolve;
                  }),
        );
        const wrapper = mount(EditorialProposalsPage);
        await flushPromises();
        expect(wrapper.text()).toContain("Loading all proposed changes");
        expect(wrapper.find('[data-test="apply-proposal"]').exists()).toBe(false);
        finish(
            proposal({
                text: {
                    page: 1,
                    totalPages: 2,
                    before: "body</p>",
                    after: "body</p><script>alert(1)</script>",
                },
            }),
        );
        await flushPromises();
        expect(wrapper.text()).toContain("Old body");
        expect(wrapper.text()).toContain("New body");
        expect(wrapper.find("script").exists()).toBe(false);
        expect(wrapper.find("[onclick]").exists()).toBe(false);
        expect(wrapper.find('[data-test="apply-proposal"]').exists()).toBe(true);
        wrapper.unmount();
    });

    it("lets the editor continue past an empty permission-filtered list page", async () => {
        api.listEditorialProposals
            .mockResolvedValueOnce({ proposals: [], nextCursor: "next-page" })
            .mockResolvedValue({ proposals: [proposal()] });
        const wrapper = mount(EditorialProposalsPage);
        await flushPromises();
        await wrapper
            .findAll("button")
            .find((button) => button.text() === "Load more")!
            .trigger("click");
        await flushPromises();
        expect(api.listEditorialProposals).toHaveBeenLastCalledWith("next-page");
        expect(wrapper.find("aside").text()).toContain("An article");
        wrapper.unmount();
    });

    it("clears private review data and disables review when the connection is lost", async () => {
        const wrapper = mount(EditorialProposalsPage);
        await flushPromises();
        connected.value = false;
        await flushPromises();
        expect(wrapper.text()).toContain("Connect to the internet");
        expect(wrapper.find('[data-test="apply-proposal"]').exists()).toBe(false);
        expect(wrapper.text()).not.toContain("Old title");
        wrapper.unmount();
    });
});
