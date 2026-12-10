import { describe, it, afterEach, beforeEach, expect, vi } from "vitest";

// Set up mocks before any imports
vi.mock("@/auth", async () => (await import("@/tests/mockAuth")).createAuthMock());
vi.mock("vue-router", async (importOriginal) => {
    const actual = await importOriginal();
    return {
        // @ts-expect-error
        ...actual,
        useRouter: () => ({
            push: vi.fn(),
            replace: vi.fn(),
            back: vi.fn(),
            currentRoute: {
                value: {
                    name: "edit",
                    params: {
                        languageCode: "eng",
                    },
                },
            },
        }),
        onBeforeRouteLeave: vi.fn(),
    };
});

// @ts-expect-error
window.scrollTo = vi.fn();

import { mount } from "@vue/test-utils";
import { db, DocType, PostType } from "luminary-shared";
import EditContent from "../../EditContent.vue";
import EditContentText from "../../EditContentText.vue";
import EditContentBasic from "../../EditContentBasic.vue";
import RichTextEditor from "../../../editor/RichTextEditor.vue";
import LTextToggle from "../../../forms/LTextToggle.vue";
import waitForExpect from "wait-for-expect";
import {
    setupTestEnvironment,
    cleanupTestEnvironment,
    mockPostDto,
    mockEnglishContentDto,
} from "./EditContent.test-utils";

describe("EditContent - Rich Text Editor and Slug Management", () => {
    beforeEach(setupTestEnvironment);
    afterEach(cleanupTestEnvironment);

    it("correctly updates text field in indexedDB from rich text editor", async () => {
        const wrapper = mount(EditContent, {
            props: {
                docType: DocType.Post,
                id: mockPostDto._id,
                languageCode: "eng",
                tagOrPostType: PostType.Blog,
            },
        });

        await waitForExpect(() => {
            expect(wrapper.find('input[name="title"]').exists()).toBe(true);
        });

        const editContentBasic = wrapper.findComponent(EditContentText);
        const richTextEditor = editContentBasic.findComponent(RichTextEditor);
        expect(richTextEditor.exists()).toBe(true);

        const authorInput = wrapper.find('input[name="author"]');
        expect(authorInput.exists()).toBe(true);
        await authorInput.setValue("New Author");

        //@ts-ignore -- valid code
        richTextEditor.vm.text = "<p>New Content</p>";

        await waitForExpect(() => {
            expect(richTextEditor.vm.text).toContain("New Content");
            expect(wrapper.html()).toContain("New Content");
        });

        const saveButton = wrapper.find('[data-test="save-button"]');
        expect(saveButton.exists()).toBe(true);
        await saveButton.trigger("click");

        await waitForExpect(async () => {
            const res = await db.localChanges.toArray();

            expect(res.length).toBe(2);
            expect((res[1].doc as any).text).toContain("New Content");
        });
    });

    const saveAuthorChange = async () => {
        const wrapper = mount(EditContent, {
            props: {
                docType: DocType.Post,
                id: mockPostDto._id,
                languageCode: "eng",
                tagOrPostType: PostType.Blog,
            },
        });
        await waitForExpect(() => {
            expect(wrapper.find('input[name="author"]').exists()).toBe(true);
        });
        await wrapper.find('input[name="author"]').setValue("New Author");
        await wrapper.find('[data-test="save-button"]').trigger("click");

        let types: string[] = [];
        await waitForExpect(async () => {
            const res = await db.localChanges.orderBy("id").toArray();
            expect(res.length).toBe(2);
            types = res.map((change) => change.doc!.type);
        });
        return types;
    };

    it("queues the content before a post the server already has", async () => {
        // The server re-stamps a post's content from its stored copy when the post is saved,
        // so content queued after the post would come back with the text from before the save.
        await db.docs.put({ ...mockPostDto, _rev: "1-abc" });

        expect(await saveAuthorChange()).toEqual([DocType.Content, DocType.Post]);
    });

    it("queues a post the server doesn't have yet before its content", async () => {
        expect(await saveAuthorChange()).toEqual([DocType.Post, DocType.Content]);
    });

    it("queues the slug change without creating a client-side redirect", async () => {
        const wrapper = mount(EditContent, {
            props: {
                docType: DocType.Post,
                id: mockPostDto._id,
                languageCode: "eng",
                tagOrPostType: PostType.Blog,
            },
        });

        await waitForExpect(async () => {
            // The API creates the redirect after accepting the content change.
            const editContentBasic = wrapper.findComponent(EditContentBasic);
            const toogle = editContentBasic.findAllComponents(LTextToggle)[0];
            const visible = toogle.find('[data-test="text-toggle-left-value"]');
            expect(visible.exists()).toBe(true);

            expect(wrapper.find('[data-test="slugSpan"]').exists()).toBe(true);
            await wrapper.find('[data-test="slugSpan"]').trigger("click");
            await wrapper.find('[name="slug"]').setValue("new-slug");
            await wrapper.find('[name="slug"]').trigger("change");
        });

        await waitForExpect(async () => {
            await wrapper.find('[data-test="save-button"]').trigger("click");
        });

        await waitForExpect(async () => {
            const res = await db.localChanges.toArray();
            expect(res.length).toBe(2);
            const contentChange = res.find((o) => o.doc?._id === mockEnglishContentDto._id);
            expect((contentChange?.doc as any).slug).toBe("new-slug");
            expect(res.some((o) => o.doc?.type === DocType.Redirect)).toBe(false);
        });
    });
});
