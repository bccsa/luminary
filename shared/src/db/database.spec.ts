import { UserActivityType } from "../types";
import "fake-indexeddb/auto";
import { describe, it, afterEach, beforeEach, expect, beforeAll, vi } from "vitest";
import waitForExpect from "wait-for-expect";
import {
    mockCategoryContentDto,
    mockCategoryDto,
    mockEnglishContentDto,
    mockFrenchContentDto,
    mockLanguageDtoEng,
    mockLanguageDtoFra,
    mockLanguageDtoSwa,
    mockPostDto,
    mockSwahiliContentDto,
} from "../tests/mockdata";

import {
    AckStatus,
    AclPermission,
    DeleteCmdDto,
    DeleteReason,
    DocType,
    TagType,
    type ContentDto,
    type PostDto,
    type TagDto,
} from "../types";
import {
    db,
    getDbVersion,
    initDatabase,
    onDocsDeletedByCommand,
    openDatabase,
} from "../db/database";
import { syncList } from "../api/sync/state";
import { accessMap } from "../permissions/permissions";
import { isConnected } from "../socket/socketio";
import { DateTime } from "luxon";
import { initConfig } from "../config";
import { config, changeReqErrors, changeReqInfo } from "../config";
import { scheduleCorpusStatsRecompute } from "../fts/ftsIndexer";

vi.mock("../fts/ftsIndexer", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../fts/ftsIndexer")>();
    return {
        ...actual,
        scheduleCorpusStatsRecompute: vi.fn(actual.scheduleCorpusStatsRecompute),
    };
});

describe("Database", async () => {
    beforeAll(async () => {
        initConfig({
            cms: true,
            docsIndex: "[type+postType]",
            apiUrl: "http://localhost:12345",
        });

        // Initialize the IndexedDB database
        await initDatabase();
    });

    beforeEach(async () => {
        // seed the fake indexDB with mock datas
        await db.docs.bulkPut([mockPostDto]);
        await db.docs.bulkPut([mockEnglishContentDto, mockFrenchContentDto]);
        await db.docs.bulkPut([mockLanguageDtoEng, mockLanguageDtoFra, mockLanguageDtoSwa]);
        await db.docs.bulkPut([mockCategoryDto, mockCategoryContentDto]);
    });

    afterEach(async () => {
        // Clear the database after each test
        await db.docs.clear();
        await db.localChanges.clear();
        changeReqInfo.value = [];
    });

    describe("bulkPut FTS stripping", () => {
        it("strips fts/ftsTokenCount from non-Content docs but keeps them on Content", async () => {
            const userDoc = {
                _id: "user-fts-strip",
                type: DocType.User,
                updatedTimeUtc: 1,
                memberOf: ["group-super-admins"],
                name: "Jane",
                email: "jane@example.com",
                fts: ["jan:1", "ane:1"],
            } as any;
            const contentDoc = {
                ...mockEnglishContentDto,
                _id: "content-fts-keep",
                fts: ["gar:3"],
                ftsTokenCount: 5,
            } as any;

            await db.bulkPut([userDoc, contentDoc]);

            const storedUser = (await db.docs.get("user-fts-strip")) as any;
            const storedContent = (await db.docs.get("content-fts-keep")) as any;

            // Non-Content: fts stripped, other fields preserved.
            expect(storedUser.fts).toBeUndefined();
            expect(storedUser.name).toBe("Jane");
            // Content: index fields retained (offline search needs them).
            expect(storedContent.fts).toEqual(["gar:3"]);
            expect(storedContent.ftsTokenCount).toBe(5);
        });
    });

    describe("bulkPut transient IndexedDB errors", () => {
        const newDoc = () => ({ ...mockEnglishContentDto, _id: "content-transient" });

        it("retries once and succeeds when the write fails on a transient error", async () => {
            const spy = vi
                .spyOn(db.docs, "bulkPut")
                .mockRejectedValueOnce(new DOMException("Transaction aborted", "AbortError"));

            await db.bulkPut([newDoc()]);

            expect(spy).toHaveBeenCalledTimes(2);
            spy.mockRestore();
        });

        it("rejects after one retry when the transient error persists", async () => {
            const spy = vi
                .spyOn(db.docs, "bulkPut")
                .mockRejectedValue(new DOMException("Transaction aborted", "AbortError"));

            await expect(db.bulkPut([newDoc()])).rejects.toMatchObject({ name: "AbortError" });
            expect(spy).toHaveBeenCalledTimes(2);
            spy.mockRestore();
        });

        it("does not retry a non-transient error", async () => {
            const spy = vi.spyOn(db.docs, "bulkPut").mockRejectedValue(new Error("boom"));

            await expect(db.bulkPut([newDoc()])).rejects.toThrow("boom");
            expect(spy).toHaveBeenCalledTimes(1);
            spy.mockRestore();
        });
    });

    describe("bulkPut unchanged docs", () => {
        it("writes only the docs that differ from the stored copy", async () => {
            const spy = vi.spyOn(db.docs, "bulkPut");
            const changedPost = { ...mockPostDto, updatedTimeUtc: mockPostDto.updatedTimeUtc + 1 };
            const newDoc = { ...mockEnglishContentDto, _id: "content-new" };

            await db.bulkPut([{ ...mockEnglishContentDto }, changedPost, newDoc]);

            expect(spy).toHaveBeenCalledTimes(1);
            expect(spy.mock.calls[0][0].map((d: any) => d._id)).toEqual([
                mockPostDto._id,
                "content-new",
            ]);
            expect(await db.docs.get(mockPostDto._id)).toEqual(changedPost);
            spy.mockRestore();
        });

        it("skips the write entirely when every doc is unchanged", async () => {
            const spy = vi.spyOn(db.docs, "bulkPut");

            await db.bulkPut([{ ...mockEnglishContentDto }, { ...mockPostDto }]);

            expect(spy).not.toHaveBeenCalled();
            spy.mockRestore();
        });

        describe("expired docs outside the CMS", () => {
            beforeEach(() => {
                config.cms = false;
            });
            afterEach(() => {
                config.cms = true;
            });

            it("does not store an expired doc", async () => {
                const expired = { ...mockEnglishContentDto, _id: "content-expired", expiryDate: 1 };

                await db.bulkPut([expired]);

                expect(await db.docs.get("content-expired")).toBeUndefined();
            });

            it("removes the stored copy when a doc arrives expired", async () => {
                const expired = {
                    ...mockEnglishContentDto,
                    updatedTimeUtc: mockEnglishContentDto.updatedTimeUtc + 1,
                    expiryDate: 1,
                };

                await db.bulkPut([expired]);

                expect(await db.docs.get(mockEnglishContentDto._id)).toBeUndefined();
            });
        });

        it("stores expired docs in the CMS", async () => {
            const expired = { ...mockEnglishContentDto, _id: "content-expired-cms", expiryDate: 1 };

            await db.bulkPut([expired]);

            expect(await db.docs.get("content-expired-cms")).toEqual(expired);
        });
    });

    it("can generate a V4 UUID", async () => {
        const uuid = db.uuid();
        const verified = uuid.match(
            /^[0-9A-F]{8}-[0-9A-F]{4}-[4][0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/i,
        );

        expect(verified![0]).toBe(uuid);
    });

    it("can get a document by its id", async () => {
        const post = await db.get<ContentDto>(mockPostDto._id);

        expect(post).toEqual(mockPostDto);
    });

    it("can get documents by their parentId", async () => {
        const postContent = await db.whereParent(mockPostDto._id, DocType.Post);

        expect(postContent.some((c) => c._id == mockEnglishContentDto._id)).toBe(true);
        expect(postContent.some((c) => c._id == mockFrenchContentDto._id)).toBe(true);
    });

    it("can get documents by their parentId and parent document type", async () => {
        const content = await db.whereParent([mockCategoryDto._id, mockPostDto._id], DocType.Tag);

        expect(content).toEqual([mockCategoryContentDto]);
    });

    it("can get documents by their parentId and language", async () => {
        const postContent = await db.whereParent(
            mockPostDto._id,
            undefined,
            mockLanguageDtoFra._id,
        );

        expect(postContent).toEqual([mockFrenchContentDto]);
    });

    it("cant insert a document if localChangesOnly is true", async () => {
        // Use a fresh id (mockPostDto is seeded in beforeEach) so "not in docs" is meaningful.
        const freshDoc = { ...mockPostDto, _id: "post-local-changes-only" } as PostDto;
        await db.upsert({ doc: freshDoc, localChangesOnly: true });

        // The doc is not written to the docs table...
        expect(await db.docs.get(freshDoc._id)).toBeUndefined();
        // ...but the change is queued in localChanges.
        const queued = await db.localChanges.where("docId").equals(freshDoc._id).first();
        expect(queued?.doc).toEqual(freshDoc);
    });

    it("can get tags by tag type with only the (required) languageId set", async () => {
        const tags = await db.tagsWhereTagType(TagType.Category, {
            languageId: mockLanguageDtoEng._id,
        });

        expect(tags).toEqual([mockCategoryDto]);
    });

    it("can get pinned tags by tag type", async () => {
        // Set pinned to true
        await db.docs.update(mockCategoryDto._id, { pinned: 1 });

        const tags = await db.tagsWhereTagType(TagType.Category, {
            filterOptions: { pinned: true },
            languageId: mockLanguageDtoEng._id,
        });
        expect(tags).toEqual([{ ...mockCategoryDto, pinned: 1 }]);

        const tags2 = await db.tagsWhereTagType(TagType.Category, {
            filterOptions: { pinned: false },
            languageId: mockLanguageDtoEng._id,
        });
        expect(tags2).toEqual([]);

        const tags3 = await db.tagsWhereTagType(TagType.Category, {
            filterOptions: { pinned: undefined },
            languageId: mockLanguageDtoEng._id,
        });
        expect(tags3).toEqual([{ ...mockCategoryDto, pinned: 1 }]);

        // Set pinned to false
        await db.docs.update(mockCategoryDto._id, { pinned: 0 });

        const tags4 = await db.tagsWhereTagType(TagType.Category, {
            filterOptions: { pinned: false },
            languageId: mockLanguageDtoEng._id,
        });
        expect(tags4).toEqual([mockCategoryDto]);

        const tags5 = await db.tagsWhereTagType(TagType.Category, {
            filterOptions: { pinned: undefined },
            languageId: mockLanguageDtoEng._id,
        });
        expect(tags5).toEqual([mockCategoryDto]);
    });

    it("can exclude tags that are not top level tags", async () => {
        // Add second category tagged with Category 1
        await db.docs.bulkPut([
            { ...mockCategoryDto, _id: "tag-category2", tags: [mockCategoryDto._id] },
        ]);

        const tags = await db.tagsWhereTagType(TagType.Category, {
            filterOptions: { topLevelOnly: true },
            languageId: mockLanguageDtoEng._id,
        });

        // Only the first category should be returned as it is not tagged with other categories
        expect(tags).toEqual([mockCategoryDto]);
    });

    it("can exclude tags that that are not in use", async () => {
        // Add second category wich is not used
        await db.docs.bulkPut([{ ...mockCategoryDto, _id: "tag-category-that-is-unused" }]);
        const tags = await db.tagsWhereTagType(TagType.Category, {
            languageId: mockLanguageDtoEng._id,
        });

        expect(tags).toEqual([mockCategoryDto]);
    });

    it("can sort tags by the latest publish date of the content of the posts / tags tagged with the tag", async () => {
        // Category 1
        // Update the publish date of the English content to be 2
        await db.docs.update(mockEnglishContentDto._id, { publishDate: 0 } as any);

        // Add a second post's content document
        await db.docs.bulkPut([
            {
                _id: "post2-content",
                title: "Post 2",
                type: DocType.Content,
                parentId: mockPostDto._id,
                language: mockLanguageDtoEng._id,
                parentTags: [mockCategoryDto._id],
                status: "published",
                publishDate: 0,
            } as ContentDto,
        ]);

        // Category 2
        // Add a second category
        await db.docs.bulkPut([
            { ...mockCategoryDto, _id: "tag-category2" },
            {
                ...mockCategoryContentDto,
                _id: "content-tag-category2",
                parentId: "tag-category2",
            } as ContentDto,
        ]);

        // Create a third content document tagged with Category 2
        await db.docs.bulkPut([
            {
                _id: "post3-content",
                type: DocType.Content,
                parentId: "post-2",
                language: mockLanguageDtoEng._id,
                parentTags: ["tag-category2"],
                status: "published",
                publishDate: 0,
            } as ContentDto,
        ]);

        // Test 1: the order should be Category 1, Category 2
        await db.docs.update(mockEnglishContentDto._id, { publishDate: 0 } as any);
        await db.docs.update("post2-content", { publishDate: 2 } as any);
        await db.docs.update("post3-content", { publishDate: 1 } as any);

        const tags = await db.tagsWhereTagType(TagType.Category, {
            languageId: mockLanguageDtoEng._id,
        });

        expect(tags.length).toBe(2);
        expect(tags[0]._id).toBe(mockCategoryDto._id);

        // Test 2: the order should be Category 2, Category 1
        await db.docs.update(mockEnglishContentDto._id, { publishDate: 0 } as any);
        await db.docs.update("post2-content", { publishDate: 1 } as any);
        await db.docs.update("post3-content", { publishDate: 2 } as any);

        const tags2 = await db.tagsWhereTagType(TagType.Category, {
            languageId: mockLanguageDtoEng._id,
        });

        expect(tags2.length).toBe(2);
        expect(tags2[0]._id).toBe("tag-category2");
    });

    it("excludes unpublished content per tag type", async () => {
        // Add a second category
        await db.docs.bulkPut([{ ...mockCategoryDto, _id: "tag-category2" }]);

        // Add a second post's content document
        await db.docs.bulkPut([
            {
                ...mockEnglishContentDto,
                _id: "post2-content",
                parentId: "draft-content",
                publishDate: 0,
                tags: ["tag-category2"],
                status: "draft",
            } as ContentDto,
        ]);

        const tags = await db.tagsWhereTagType(TagType.Category, {
            languageId: mockLanguageDtoEng._id,
        });

        expect(tags.length).toBe(1);
        expect(tags[0]._id).toBe(mockCategoryDto._id); // Only the first category should be returned
    });

    it("excludes content published in the future per tag type", async () => {
        // Add a second category
        await db.docs.bulkPut([{ ...mockCategoryDto, _id: "tag-category2" }]);

        // Add a second post's content document
        await db.docs.bulkPut([
            {
                ...mockEnglishContentDto,
                _id: "post2-content",
                parentId: "draft-content",
                publishDate: Date.now() + 10000,
                tags: ["tag-category2"],
                status: "published",
            } as ContentDto,
        ]);

        const tags = await db.tagsWhereTagType(TagType.Category, {
            languageId: mockLanguageDtoEng._id,
        });

        expect(tags.length).toBe(1);
        expect(tags[0]._id).toBe(mockCategoryDto._id); // Only the first category should be returned
    });

    it("excludes expired content per tag type", async () => {
        // Add a second category
        await db.docs.bulkPut([{ ...mockCategoryDto, _id: "tag-category2" }]);

        // Add a second post's content document
        await db.docs.bulkPut([
            {
                ...mockEnglishContentDto,
                _id: "post2-content",
                parentId: "draft-content",
                expiryDate: Date.now() - 10000,
                tags: ["tag-category2"],
                status: "published",
            } as ContentDto,
        ]);

        const tags = await db.tagsWhereTagType(TagType.Category, {
            languageId: mockLanguageDtoEng._id,
        });

        expect(tags.length).toBe(1);
        expect(tags[0]._id).toBe(mockCategoryDto._id); // Only the first category should be returned
    });

    it("can get content documents by tag", async () => {
        const docs = await db.contentWhereTag(mockCategoryDto._id, {
            languageId: mockLanguageDtoEng._id,
        });

        expect(docs).toEqual([mockEnglishContentDto]);
    });

    it("can sort and limit content documents by tag", async () => {
        // Set the publish date Post1's content document
        await db.docs.update(mockEnglishContentDto._id, {
            publishDate: 0,
            tags: [mockCategoryDto._id],
            title: "Post 1",
        } as any);

        // Add a second post's content document
        await db.docs.bulkPut([
            {
                ...mockEnglishContentDto,
                _id: "post2-content",
                parentId: "post-post2",
                tags: [mockCategoryDto._id],
                status: "published",
                publishDate: 2,
                title: "Post 2",
            } as ContentDto,
        ]);

        // Test 1: Sort ascending
        const res1 = await db.contentWhereTag(mockCategoryDto._id, {
            languageId: mockLanguageDtoEng._id,
            sortOptions: { sortBy: "publishDate" },
        });

        expect(res1.length).toBe(2);
        expect(res1[0]._id).toBe(mockEnglishContentDto._id);

        // Test 2: Sort descending
        const res2 = await db.contentWhereTag(mockCategoryDto._id, {
            languageId: mockLanguageDtoEng._id,
            sortOptions: { sortBy: "publishDate", sortOrder: "desc" },
        });

        expect(res2.length).toBe(2);
        expect(res2[0]._id).toBe("post2-content");

        // Test 3: Sort by title
        const res3 = await db.contentWhereTag(mockCategoryDto._id, {
            languageId: mockLanguageDtoEng._id,
            sortOptions: { sortBy: "title" },
        });

        expect(res3.length).toBe(2);
        expect(res3[0].title).toBe("Post 1");

        // Test 4: Sort by title descending
        const res4 = await db.contentWhereTag(mockCategoryDto._id, {
            languageId: mockLanguageDtoEng._id,
            sortOptions: { sortBy: "title", sortOrder: "desc" },
        });

        expect(res4.length).toBe(2);
        expect(res4[0].title).toBe("Post 2");

        // Test 5: Limit
        const res5 = await db.contentWhereTag(mockCategoryDto._id, {
            languageId: mockLanguageDtoEng._id,
            sortOptions: { sortBy: "publishDate" },
            filterOptions: { limit: 1 },
        });

        expect(res5.length).toBe(1);
        expect(res5[0]._id).toBe(mockEnglishContentDto._id);

        // Test 6: Limit with descending sort
        const res6 = await db.contentWhereTag(mockCategoryDto._id, {
            languageId: mockLanguageDtoEng._id,
            sortOptions: { sortBy: "publishDate", sortOrder: "desc" },
            filterOptions: { limit: 1 },
        });

        expect(res6.length).toBe(1);
        expect(res6[0]._id).toBe("post2-content");
    });

    it("can get content documents by tag filtered by document type", async () => {
        // Add a second tag document tagged with our mockCategoryDto
        const category2 = {
            ...mockCategoryDto,
            _id: "category-2",
            parentTags: [mockCategoryDto._id],
        } as TagDto;
        const category2Content = {
            ...mockCategoryContentDto,
            _id: "category-2-content",
            parentId: "category-2",
            parentTags: [mockCategoryDto._id],
        } as ContentDto;
        await db.docs.bulkPut([category2, category2Content]);

        const docs = await db.contentWhereTag(mockCategoryDto._id, {
            languageId: mockLanguageDtoEng._id,
            filterOptions: { docType: DocType.Post },
        });

        // This test should only return the post document's content
        expect(docs).toEqual([mockEnglishContentDto]);

        const docs2 = await db.contentWhereTag(mockCategoryDto._id, {
            languageId: mockLanguageDtoEng._id,
            filterOptions: { docType: DocType.Tag },
        });

        // This test should only return the second tag document's content
        expect(docs2).toEqual([category2Content]);

        const docs3 = await db.contentWhereTag(mockCategoryDto._id, {
            languageId: mockLanguageDtoEng._id,
        });

        // This test should return both post and tag documents
        expect(docs3.length).toBe(2);
        expect(docs3.find((d) => d._id == mockEnglishContentDto._id)).toEqual(
            mockEnglishContentDto,
        );
        expect(docs3.find((d) => d._id == category2Content._id)).toEqual(category2Content);
    });

    it("can upsert a document into the database and queue the change to be sent to the API", async () => {
        await db.upsert({ doc: mockPostDto });

        // Check if the local change is queued
        await waitForExpect(async () => {
            const localChange = await db.localChanges
                .where("docId")
                .equals(mockPostDto._id)
                .first();
            expect(localChange?.doc).toEqual(mockPostDto);
        });

        // Check if the document is in the database
        const post = await db.get<PostDto>(mockPostDto._id);
        expect(post).toEqual(mockPostDto);
    });

    it("can overwrite a local (offline) change request with a new one", async () => {
        // Queue a local change
        await db.upsert({ doc: mockPostDto });
        const localChange = await db.localChanges.where("docId").equals(mockPostDto._id).toArray();
        expect(localChange.length).toBe(1);

        // Queue a new local change
        const newPost = { ...mockPostDto, title: "New Title" };
        await db.upsert({ doc: newPost, overwriteLocalChanges: true });
        const newLocalChange = await db.localChanges
            .where("docId")
            .equals(mockPostDto._id)
            .toArray();

        // Check that only one local change exists and it is the new one
        expect(newLocalChange.length).toBe(1);
        expect(newLocalChange[0].doc).toEqual(newPost);
    });

    it("can apply a successful change request acknowledgement", async () => {
        // Queue a local change
        await db.upsert({ doc: mockPostDto });
        const localChange = await db.localChanges.where("docId").equals(mockPostDto._id).first();
        expect(localChange).toBeDefined();

        // Apply the local change
        await db.applyLocalChangeAck({ ack: AckStatus.Accepted }, localChange!);

        // Check if the local change is removed
        const localChangeAfter = await db.localChanges
            .where("docId")
            .equals(mockPostDto._id)
            .first();
        expect(localChangeAfter).toBeUndefined();
    });

    it("stores accepted acknowledgement info", async () => {
        changeReqInfo.value = [];
        await db.upsert({ doc: mockPostDto });
        const localChange = await db.localChanges.where("docId").equals(mockPostDto._id).first();

        await db.applyLocalChangeAck(
            { ack: AckStatus.Accepted, info: ["Created a redirect"] },
            localChange!,
        );

        expect(changeReqInfo.value).toEqual(["Created a redirect"]);
    });

    it("can apply a failed change request acknowledgement with a document", async () => {
        // Queue a local change
        await db.upsert({ doc: mockEnglishContentDto });
        const localChange = await db.localChanges
            .where("docId")
            .equals(mockEnglishContentDto._id)
            .first();
        expect(localChange).toBeDefined();

        // Apply the local change
        const ackDoc = { ...mockEnglishContentDto, title: "Old Title 123" };
        await db.applyLocalChangeAck(
            {
                ack: AckStatus.Rejected,
                docs: [ackDoc],
            },
            localChange!,
        );

        // Check if the local change is removed
        const localChangeAfter = await db.localChanges
            .where("docId")
            .equals(mockEnglishContentDto._id)
            .first();
        expect(localChangeAfter).toBeUndefined();

        // Check if the document is updated with the acked document
        const post = await db.get<ContentDto>(mockEnglishContentDto._id);
        expect(post).toEqual(ackDoc);
    });

    it("can apply a failed change request acknowledgement without a document", async () => {
        // Queue a local change
        await db.upsert({ doc: mockEnglishContentDto });
        const localChange = await db.localChanges
            .where("docId")
            .equals(mockEnglishContentDto._id)
            .first();
        expect(localChange).toBeDefined();

        // Apply the local change
        await db.applyLocalChangeAck(
            {
                ack: AckStatus.Rejected,
            },
            localChange!,
        );

        // Check if the local change is removed
        const localChangeAfter = await db.localChanges
            .where("docId")
            .equals(mockEnglishContentDto._id)
            .first();
        expect(localChangeAfter).toBeUndefined();

        // Check if the document is removed from the database
        const post = await db.get<ContentDto>(mockEnglishContentDto._id);
        expect(post).toBeUndefined();
    });

    it("does not surface a changeReqError when the rejection is a concurrent delete", async () => {
        changeReqErrors.value = [];

        // Queue a local change
        await db.upsert({ doc: mockEnglishContentDto });
        const localChange = await db.localChanges
            .where("docId")
            .equals(mockEnglishContentDto._id)
            .first();
        expect(localChange).toBeDefined();

        // Apply the rejection CouchDB reports for a write against an already-deleted doc
        await db.applyLocalChangeAck({ ack: AckStatus.Rejected, message: "deleted" }, localChange!);

        // No error toast for this case — the local copy is already cleaned up below
        expect(changeReqErrors.value).toEqual([]);

        // Check if the local change is removed
        const localChangeAfter = await db.localChanges
            .where("docId")
            .equals(mockEnglishContentDto._id)
            .first();
        expect(localChangeAfter).toBeUndefined();

        // Check if the document is removed from the database
        const post = await db.get<ContentDto>(mockEnglishContentDto._id);
        expect(post).toBeUndefined();
    });

    it("still surfaces a changeReqError for other rejection reasons", async () => {
        changeReqErrors.value = [];

        // Queue a local change
        await db.upsert({ doc: mockEnglishContentDto });
        const localChange = await db.localChanges
            .where("docId")
            .equals(mockEnglishContentDto._id)
            .first();
        expect(localChange).toBeDefined();

        await db.applyLocalChangeAck(
            { ack: AckStatus.Rejected, message: "Some other error" },
            localChange!,
        );

        expect(changeReqErrors.value).toEqual(["Some other error"]);
    });

    it("quiet source db keeps local docs on rejected ack without docs", async () => {
        changeReqErrors.value = [];
        const sourceDb = await openDatabase({
            name: "luminary-user-db-quiet-spec",
            docsIndex: "",
            syncListKey: "syncList:user:quiet-spec",
            requestPersistentStorage: false,
            includeUserActivityTable: false,
            quietAcks: true,
        });

        try {
            const userActivityDoc = {
                _id: "user-activity-1",
                type: UserActivityType.Viewed,
                updatedTimeUtc: 1,
            } as ContentDto;

            await sourceDb.docs.put(userActivityDoc);
            const localChangeId = await sourceDb.localChanges.put({
                doc: userActivityDoc,
                docId: userActivityDoc._id,
            });
            const localChange = await sourceDb.localChanges.get(localChangeId);

            await sourceDb.applyLocalChangeAck({ ack: AckStatus.Rejected }, localChange as any);

            expect(await sourceDb.docs.get(userActivityDoc._id)).toEqual(userActivityDoc);
            expect(changeReqErrors.value).toEqual([]);
        } finally {
            sourceDb.close();
            await sourceDb.delete();
        }
    });

    it("named source db clear() resets all source tables and purge() is blocked", async () => {
        const sourceDb = await openDatabase({
            name: "luminary-user-db-clear-spec",
            docsIndex: "",
            syncListKey: "syncList:user:clear-spec",
            requestPersistentStorage: false,
            includeUserActivityTable: false,
            quietAcks: true,
        });

        try {
            await sourceDb.docs.put({
                _id: "source-doc-1",
                type: UserActivityType.Viewed,
                updatedTimeUtc: 1,
            } as ContentDto);
            await sourceDb.localChanges.put({
                doc: { _id: "source-doc-1", type: UserActivityType.Viewed, updatedTimeUtc: 1 },
                docId: "source-doc-1",
            } as any);
            await sourceDb.setLuminaryInternals("x", 1);
            await sourceDb.retention.put({ docId: "source-doc-1", retainUntil: 123 });

            await sourceDb.clear();

            expect(await sourceDb.docs.count()).toBe(0);
            expect(await sourceDb.localChanges.count()).toBe(0);
            expect(await sourceDb.luminaryInternals.count()).toBe(0);
            expect(await sourceDb.retention.count()).toBe(0);
            await expect(sourceDb.purge()).rejects.toThrow(
                "purge() is only supported on the default database instance",
            );
        } finally {
            sourceDb.close();
            await sourceDb.delete();
        }
    });

    it("upsert returns the queued localChanges entry's id", async () => {
        const { localChangeId } = await db.upsert({ doc: mockPostDto });
        const localChange = await db.localChanges.get(localChangeId);
        expect(localChange?.docId).toEqual(mockPostDto._id);
    });

    it("waitForLocalChangeAck resolves with the real ack once applyLocalChangeAck runs", async () => {
        const { localChangeId } = await db.upsert({ doc: mockPostDto });
        const localChange = await db.localChanges.get(localChangeId);

        const waiter = db.waitForLocalChangeAck(localChangeId);
        await db.applyLocalChangeAck({ ack: AckStatus.Accepted }, localChange!);

        await expect(waiter).resolves.toEqual({ ack: AckStatus.Accepted });
    });

    it("waitForLocalChangeAck resolves with a rejected ack too", async () => {
        const { localChangeId } = await db.upsert({ doc: mockEnglishContentDto });
        const localChange = await db.localChanges.get(localChangeId);

        const waiter = db.waitForLocalChangeAck(localChangeId);
        await db.applyLocalChangeAck(
            { ack: AckStatus.Rejected, message: "conflict" },
            localChange!,
        );

        await expect(waiter).resolves.toEqual({ ack: AckStatus.Rejected, message: "conflict" });
    });

    it("waitForLocalChangeAck returns an ack applied before the caller starts waiting", async () => {
        const { localChangeId } = await db.upsert({ doc: mockPostDto });
        const localChange = await db.localChanges.get(localChangeId);

        await db.applyLocalChangeAck({ ack: AckStatus.Accepted }, localChange!);

        await expect(db.waitForLocalChangeAck(localChangeId)).resolves.toEqual({
            ack: AckStatus.Accepted,
        });
    });

    it("supports multiple waiters for the same local change", async () => {
        const { localChangeId } = await db.upsert({ doc: mockPostDto });
        const localChange = await db.localChanges.get(localChangeId);
        const first = db.waitForLocalChangeAck(localChangeId);
        const second = db.waitForLocalChangeAck(localChangeId);

        await db.applyLocalChangeAck({ ack: AckStatus.Accepted }, localChange!);

        await expect(Promise.all([first, second])).resolves.toEqual([
            { ack: AckStatus.Accepted },
            { ack: AckStatus.Accepted },
        ]);
    });

    it("replaces a transient upload failure with a later real server acknowledgement", async () => {
        const { localChangeId } = await db.upsert({ doc: mockPostDto });
        const localChange = await db.localChanges.get(localChangeId);
        const firstAttempt = db.waitForLocalChangeAck(localChangeId);

        db.failLocalChangeAck(localChangeId, "connection lost");
        await expect(firstAttempt).resolves.toEqual({
            ack: AckStatus.Rejected,
            message: "connection lost",
        });

        await db.applyLocalChangeAck({ ack: AckStatus.Accepted }, localChange!);
        await expect(db.waitForLocalChangeAck(localChangeId)).resolves.toEqual({
            ack: AckStatus.Accepted,
        });
    });

    it("waitForLocalChangeAck resolves a superseded change instead of hanging forever", async () => {
        // First queued change for a doc — nobody ever sends/acks this one directly.
        const { localChangeId: firstId } = await db.upsert({ doc: mockPostDto });
        const waiter = db.waitForLocalChangeAck(firstId);

        // A second edit to the same doc overwrites the queued change before the first
        // ever gets a real ack — the waiter must not hang forever.
        await db.upsert({
            doc: { ...mockPostDto, title: "changed again" },
            overwriteLocalChanges: true,
        });

        await expect(waiter).resolves.toEqual({
            ack: AckStatus.Accepted,
            message: "Superseded by a newer local change",
        });
    });

    it("can purge the local database", async () => {
        // Queue a local change and check if it exists in the docs and localChanges tables
        await db.upsert({ doc: mockPostDto });
        const localChange = await db.localChanges.where("docId").equals(mockPostDto._id).first();
        const doc = await db.get<PostDto>(mockPostDto._id);
        expect(localChange).toBeDefined();
        expect(doc).toEqual(mockPostDto);

        // Purge the local database
        await db.purge();

        // Check that the local changes table is empty
        const localChanges = await db.localChanges.toArray();
        expect(localChanges.length).toBe(0);

        // Check that the docs table is empty
        const docs = await db.docs.toArray();
        expect(docs.length).toBe(0);
    });

    it("purge resolves pending local change acknowledgement waiters", async () => {
        const { localChangeId } = await db.upsert({ doc: mockPostDto });
        const waiter = db.waitForLocalChangeAck(localChangeId);

        await db.purge();

        await expect(waiter).resolves.toEqual({
            ack: AckStatus.Rejected,
            message: "Local database was purged before the change could be uploaded",
        });
    });

    it("purge also clears the retention table and the response cache", async () => {
        await db.docs.bulkPut([mockPostDto]);
        await db.retention.put({ docId: mockPostDto._id, retainUntil: Date.now() + 1e9 });
        localStorage.setItem(
            "hqcache:some-feed",
            JSON.stringify({ local: [mockPostDto], remote: [] }),
        );
        localStorage.setItem("languages", '["lang-en"]'); // unrelated key must survive

        await db.purge();

        expect((await db.retention.toArray()).length).toBe(0);
        expect(localStorage.getItem("hqcache:some-feed")).toBeNull();
        expect(localStorage.getItem("languages")).toBe('["lang-en"]');
    });

    it("purge leaves the user activity table alone", async () => {
        await db.userActivity.clear();
        await db.userActivity.put({
            _id: "liked:post-1",
            type: "liked",
            parentId: "post-1",
            updatedTimeUtc: 1,
        });
        await db.docs.bulkPut([mockPostDto]);

        await db.purge();

        // The cache is gone, the user's own record is not.
        expect((await db.docs.toArray()).length).toBe(0);
        expect(await db.userActivity.get("liked:post-1")).toBeDefined();

        // Not covered by purge, so it must not leak into the tests that follow.
        await db.userActivity.clear();
    });

    describe("revoked documents", () => {
        afterEach(() => {
            isConnected.value = false;
            accessMap.value = {};
        });

        it("removes documents with memberOf field when access to a group is revoked", async () => {
            const docs = [
                {
                    _id: "doc1",
                    type: DocType.Post, // Test Post documents
                    memberOf: ["group-private-users"],
                    updatedTimeUtc: 0,
                },
                {
                    _id: "doc2",
                    type: DocType.Tag, // Test Tag documents
                    memberOf: ["group-private-users"],
                    updatedTimeUtc: 0,
                },
                {
                    _id: "doc3",
                    type: DocType.Content, // Test Content documents
                    memberOf: ["group-private-users"],
                    parentId: "doc1",
                    updatedTimeUtc: 0,
                    parentType: DocType.Post,
                },
                {
                    _id: "doc6",
                    type: DocType.Post,
                    memberOf: ["group-private-users", "group-public-users"], // This document should not be removed as it is also a member of 'group-public-users'
                    updatedTimeUtc: 0,
                },
                {
                    _id: "doc7",
                    type: DocType.Content,
                    memberOf: ["group-private-users", "group-public-users"], // This document should not be removed as it is also a member of 'group-public-users'
                    parentId: "doc6", // This document should not be removed as it's parent is also a member of 'group-public-users'
                    updatedTimeUtc: 0,
                    parentType: DocType.Post,
                },
                {
                    _id: "doc8",
                    type: DocType.Content, // Test orphaned content documents (used by the reference app where Post and Tag documents are not synced to the clients)
                    memberOf: ["group-private-users"],
                    parentId: "doc-non-existent",
                    updatedTimeUtc: 0,
                    parentType: DocType.Post,
                },
            ];
            await db.docs.bulkPut(docs);

            // Simulate receiving an accessMap update that only gives access to 'group-public-users'
            accessMap.value = {
                "group-public-users": {
                    [DocType.Post]: {
                        view: true,
                        cmsView: true,
                        assign: true,
                    },
                },
            };
            isConnected.value = true;

            await waitForExpect(async () => {
                const remainingDocs = await db.docs.toArray();
                expect(remainingDocs).toHaveLength(2);
                expect(remainingDocs.find((doc) => doc._id === "doc6")).toBeDefined();
                expect(remainingDocs.find((doc) => doc._id === "doc7")).toBeDefined();
            });
        });

        it("removes content documents when access to the language document is revoked", async () => {
            const docs = [
                {
                    _id: "doc1",
                    type: DocType.Post, // Parent document - will not be removed as it is a member of 'group-public-users'
                    memberOf: ["group-public-users"],
                    updatedTimeUtc: 0,
                },
                {
                    _id: "doc2",
                    type: DocType.Tag, // Parent document - will not be removed as it is a member of 'group-public-users'
                    memberOf: ["group-public-users"],
                    updatedTimeUtc: 0,
                },
                {
                    _id: "doc3",
                    type: DocType.Content, // Test Content documents for Posts - should be removed as access to the language is revoked
                    parentId: "doc1",
                    updatedTimeUtc: 0,
                    language: "lang1",
                },
                {
                    _id: "doc4",
                    type: DocType.Content, // Test Content documents for Tags - should be removed as access to the language is revoked
                    parentId: "doc2",
                    updatedTimeUtc: 0,
                    language: "lang1",
                },
                {
                    _id: "doc5",
                    type: DocType.Content, // Test Content documents for Posts - should NOT be removed as access to the language is not revoked
                    parentId: "doc1",
                    updatedTimeUtc: 0,
                    language: "lang2",
                },
                {
                    _id: "lang1",
                    type: DocType.Language, // Test Language document - will be removed as it is not a member of 'group-public-users'
                    memberOf: ["group-private-users"],
                    updatedTimeUtc: 0,
                },
                {
                    _id: "lang2",
                    type: DocType.Language, // Test Language document - will not be removed as it is a member of 'group-public-users'
                    memberOf: ["group-public-users"],
                    updatedTimeUtc: 0,
                },
            ];
            await db.docs.bulkPut(docs);

            // Simulate receiving an accessMap update that only gives access to 'group-public-users'
            accessMap.value = {
                "group-public-users": {
                    [DocType.Post]: {
                        view: true,
                        cmsView: true,
                        assign: true,
                    },
                    [DocType.Tag]: {
                        view: true,
                        cmsView: true,
                    },
                    [DocType.Language]: {
                        view: true,
                        cmsView: true,
                    },
                },
            };
            isConnected.value = true;

            await waitForExpect(async () => {
                const remainingDocs = await db.docs.toArray();
                expect(remainingDocs).toHaveLength(4);
                expect(remainingDocs.find((doc) => doc._id === "doc1")).toBeDefined();
                expect(remainingDocs.find((doc) => doc._id === "doc2")).toBeDefined();
                expect(remainingDocs.find((doc) => doc._id === "doc5")).toBeDefined();
                expect(remainingDocs.find((doc) => doc._id === "lang2")).toBeDefined();
            });
        });

        it("removes documents with acl field when access to a group is revoked", async () => {
            const docs = [
                {
                    _id: "group-private-users", // Should be removed as it is not 'group-public-users'
                    type: DocType.Group,
                    acl: [
                        {
                            type: DocType.Group,
                            groupId: "g1",
                            permission: [AclPermission.View],
                        },
                    ],
                    updatedTimeUtc: 0,
                },
                {
                    _id: "group-public-users", // Should be kept as it is 'group-public-users'
                    type: DocType.Group,
                    acl: [
                        {
                            type: DocType.Group,
                            groupId: "g2",
                            permission: [AclPermission.View],
                        },
                    ],
                    updatedTimeUtc: 0,
                },
            ];
            await db.docs.bulkPut(docs);

            // Simulate receiving an accessMap update that only gives access to 'group-public-users'
            accessMap.value = {
                "group-public-users": {
                    [DocType.Group]: {
                        view: true,
                        cmsView: true,
                        assign: true,
                    },
                },
            };
            isConnected.value = true;

            await waitForExpect(async () => {
                const remainingDocs = await db.docs.toArray();
                expect(remainingDocs).toHaveLength(1);
                expect(remainingDocs.find((doc) => doc._id === "group-public-users")).toBeDefined();
            });
        });

        it("does NOT purge groups when the accessMap transitions to empty (not yet loaded)", async () => {
            // Regression: an empty accessMap is the not-loaded default, not "no access". Purging on
            // it matched every group with an `acl` field and deleted them all before clientConfig
            // populated the real map. The guard in the accessMap watcher must short-circuit instead.
            const group = {
                _id: "group-public-users",
                type: DocType.Group,
                acl: [{ type: DocType.Group, groupId: "g2", permission: [AclPermission.View] }],
                updatedTimeUtc: 0,
            };
            await db.docs.bulkPut([group]);

            // Populated map → watcher runs deleteRevoked; the accessible group is kept.
            accessMap.value = {
                "group-public-users": {
                    [DocType.Group]: { view: true, assign: true, cmsView: true },
                },
            };
            isConnected.value = true;
            await waitForExpect(async () => {
                expect(await db.docs.get("group-public-users")).toBeDefined();
            });

            // Transition to an empty map (simulating a not-loaded/cleared state). The watcher
            // fires but the guard must short-circuit, so the group survives.
            accessMap.value = {};
            await new Promise((resolve) => setTimeout(resolve, 50));

            const remainingGroups = await db.docs.where("type").equals(DocType.Group).toArray();
            expect(remainingGroups).toHaveLength(1);
            expect(remainingGroups[0]._id).toBe("group-public-users");
        });
    });

    describe("search stats after an access change", () => {
        const map = { "g-public": { [DocType.Post]: { view: true, cmsView: true } } };
        const stale = async () =>
            (await db.luminaryInternals.get("corpusStatsStale")) !== undefined;

        beforeEach(async () => {
            await db.docs.clear();
            accessMap.value = map;
            await waitForExpect(async () => {
                expect(await db.getLuminaryInternals("reconciledAccessMap")).toBe(
                    JSON.stringify(map),
                );
            });
            await db.luminaryInternals.delete("corpusStatsStale");
        });

        afterEach(async () => {
            accessMap.value = {};
            await db.docs.clear();
            await db.purge();
        });

        it("stay current when the change removed nothing", async () => {
            await db.docs.bulkPut([
                { _id: "p1", type: DocType.Post, memberOf: ["g-public"], updatedTimeUtc: 0 },
            ] as PostDto[]);
            await db.luminaryInternals.delete("corpusStatsStale");

            await db.deleteRevoked();
            await new Promise((resolve) => setTimeout(resolve, 20));

            expect(await stale()).toBe(false);
        });

        it("go out of date when the change removed content", async () => {
            await db.docs.bulkPut([
                { _id: "p2", type: DocType.Post, memberOf: ["g-private"], updatedTimeUtc: 0 },
                {
                    _id: "c2",
                    type: DocType.Content,
                    parentId: "p2",
                    parentType: DocType.Post,
                    memberOf: ["g-private"],
                    updatedTimeUtc: 0,
                },
            ] as PostDto[]);
            await db.luminaryInternals.delete("corpusStatsStale");

            await db.deleteRevoked();
            await new Promise((resolve) => setTimeout(resolve, 20));

            expect(await db.docs.get("c2")).toBeUndefined();
            expect(await stale()).toBe(true);
        });

        it("stay current when the change removed only docs that are not content", async () => {
            await db.docs.bulkPut([
                { _id: "p3", type: DocType.Post, memberOf: ["g-private"], updatedTimeUtc: 0 },
            ] as PostDto[]);
            await db.luminaryInternals.delete("corpusStatsStale");

            await db.deleteRevoked();
            await new Promise((resolve) => setTimeout(resolve, 20));

            expect(await db.docs.get("p3")).toBeUndefined();
            expect(await stale()).toBe(false);
        });

        it("go out of date when an eviction fails, as it may have removed content first", async () => {
            const original = (db as any).whereNotMemberOfAsCollection.bind(db);
            const spy = vi
                .spyOn(db as any, "whereNotMemberOfAsCollection")
                .mockImplementation((groups: any, docType: any) => {
                    if (docType === DocType.Redirect) throw new Error("eviction failed");
                    return original(groups, docType);
                });
            vi.mocked(scheduleCorpusStatsRecompute).mockClear();

            try {
                await expect(db.deleteRevoked()).rejects.toThrow("eviction failed");
            } finally {
                spy.mockRestore();
            }

            expect(scheduleCorpusStatsRecompute).toHaveBeenCalled();
        });
    });

    describe("search stats after a local change", () => {
        beforeEach(() => vi.mocked(scheduleCorpusStatsRecompute).mockClear());

        it("go out of date when content is saved", async () => {
            await db.upsert({ doc: { ...mockEnglishContentDto, title: "Edited" } });
            expect(scheduleCorpusStatsRecompute).toHaveBeenCalled();
        });

        it("go out of date when a post is deleted with its content", async () => {
            await db.upsert({ doc: { ...mockPostDto, deleteReq: 1 } });
            expect(await db.docs.get(mockEnglishContentDto._id)).toBeUndefined();
            expect(scheduleCorpusStatsRecompute).toHaveBeenCalled();
        });

        it("stay current when only a post is saved", async () => {
            await db.upsert({ doc: { ...mockPostDto, updatedTimeUtc: 2 } });
            expect(scheduleCorpusStatsRecompute).not.toHaveBeenCalled();
        });

        it("go out of date when a refused content change is replaced by the server's copy", async () => {
            await db.upsert({ doc: mockEnglishContentDto, localChangesOnly: true });
            const localChange = await db.localChanges
                .where("docId")
                .equals(mockEnglishContentDto._id)
                .first();
            vi.mocked(scheduleCorpusStatsRecompute).mockClear();

            await db.applyLocalChangeAck(
                {
                    ack: AckStatus.Rejected,
                    message: "refused",
                    docs: [{ ...mockEnglishContentDto, title: "Server" }],
                },
                localChange!,
            );

            expect(scheduleCorpusStatsRecompute).toHaveBeenCalled();
        });

        it("go out of date when a refused content create is removed", async () => {
            const created = { ...mockEnglishContentDto, _id: "content-refused" };
            await db.upsert({ doc: created });
            const localChange = await db.localChanges.where("docId").equals(created._id).first();
            vi.mocked(scheduleCorpusStatsRecompute).mockClear();

            await db.applyLocalChangeAck(
                { ack: AckStatus.Rejected, message: "refused" },
                localChange!,
            );

            expect(await db.docs.get(created._id)).toBeUndefined();
            expect(scheduleCorpusStatsRecompute).toHaveBeenCalled();
        });
    });

    // Regression (#160 partial-sync): deleteRevoked() must keep syncList consistent with the docs
    // it evicts. Otherwise a revoked group's docs leave `docs` while its column stays at `eof`, so
    // a later re-grant (same memberOf — no growth path triggers) trusts the stale eof and never
    // re-walks → only the ~1000ms head-tolerance re-fetch survives ("one post / one tag").
    describe("revoked syncList reconciliation", () => {
        afterEach(async () => {
            isConnected.value = false;
            accessMap.value = {};
            syncList.value = [];
            await db.setSyncList();
            await db.docs.clear();
            // Each test seeds syncList directly, so forget the map the previous test reconciled.
            await db.purge();
        });

        it("skips the revoke scan when the map matches the one last reconciled", async () => {
            const map = { "g-public": { [DocType.Post]: { view: true, cmsView: true } } };
            const spy = vi.spyOn(db, "deleteRevoked");

            accessMap.value = map;
            await waitForExpect(async () => {
                expect(await db.getLuminaryInternals("reconciledAccessMap")).toBe(
                    JSON.stringify(map),
                );
            });
            expect(spy).toHaveBeenCalledTimes(1);

            // The server re-sends the same map on the next connect: a new object, same content.
            accessMap.value = {};
            accessMap.value = JSON.parse(JSON.stringify(map));
            await new Promise((resolve) => setTimeout(resolve, 50));
            expect(spy).toHaveBeenCalledTimes(1);

            accessMap.value = {
                ...map,
                "g-private": { [DocType.Post]: { view: true, cmsView: true } },
            };
            await waitForExpect(() => expect(spy).toHaveBeenCalledTimes(2));
            spy.mockRestore();
        });

        it("drops a column whose only group lost access (full loss → re-walk on re-grant)", async () => {
            await db.docs.clear();
            await db.docs.bulkPut([
                { _id: "p1", type: DocType.Post, memberOf: ["g-private"], updatedTimeUtc: 0 },
            ] as PostDto[]);
            syncList.value = [
                {
                    chunkType: "post",
                    memberOf: ["g-private"],
                    blockStart: 1e15,
                    blockEnd: 0,
                    eof: true,
                },
            ];
            await db.setSyncList();

            // Access shrinks to g-public only (g-private revoked) — mirrors CMS logout→public.
            isConnected.value = true;
            accessMap.value = {
                "g-public": { [DocType.Post]: { view: true, cmsView: true } },
            };

            await waitForExpect(async () => {
                // doc evicted (existing behaviour) AND the now-orphan eof column is gone (the fix)
                expect(await db.docs.get("p1")).toBeUndefined();
                expect(syncList.value.some((e) => e.chunkType === "post")).toBe(false);
            });
        });

        it("trims only the revoked group from a multi-group column (partial loss)", async () => {
            await db.docs.clear();
            syncList.value = [
                {
                    chunkType: "post",
                    memberOf: ["g-private", "g-public"],
                    blockStart: 1e15,
                    blockEnd: 0,
                    eof: true,
                },
            ];
            await db.setSyncList();

            isConnected.value = true;
            accessMap.value = {
                "g-public": { [DocType.Post]: { view: true, cmsView: true } },
            };

            await waitForExpect(() => {
                const col = syncList.value.find((e) => e.chunkType === "post");
                expect(col).toBeDefined();
                expect(col!.memberOf).toEqual(["g-public"]);
            });
        });

        it("trims Content/DeleteCmd columns by their parent (subType) permission", async () => {
            await db.docs.clear();
            syncList.value = [
                {
                    chunkType: "content:post",
                    memberOf: ["g-private"],
                    blockStart: 1e15,
                    blockEnd: 0,
                    eof: true,
                    languages: ["lang1"],
                },
                {
                    chunkType: "deleteCmd:post",
                    memberOf: ["g-private"],
                    blockStart: 1e15,
                    blockEnd: 0,
                    eof: true,
                },
            ];
            await db.setSyncList();

            isConnected.value = true;
            accessMap.value = {
                "g-public": { [DocType.Post]: { view: true, cmsView: true } },
            };

            await waitForExpect(() => {
                // g-private revoked on Post → its Content & DeleteCmd children's columns drop too
                expect(syncList.value.some((e) => e.chunkType.startsWith("content"))).toBe(false);
                expect(syncList.value.some((e) => e.chunkType.startsWith("deleteCmd"))).toBe(false);
            });
        });
    });

    it("deletes expired documents when not in cms-mode", async () => {
        // Temporarily disable CMS mode — expiryDate is already in the base schema so
        // re-initializing the DB is not needed and would trigger deleteRevoked() side effects.
        config.cms = false;

        const now = DateTime.now();
        const expiredDate = now.minus({ days: 5 }).toMillis();
        const futureExpiredDate = now.plus({ days: 5 }).toMillis();

        const docs: ContentDto[] = [
            {
                ...mockEnglishContentDto,
                expiryDate: expiredDate,
            },
            {
                ...mockFrenchContentDto,
                expiryDate: expiredDate,
            },
            {
                ...mockSwahiliContentDto,
                expiryDate: futureExpiredDate,
            },
            {
                ...mockEnglishContentDto,
                expiryDate: futureExpiredDate,
            },
        ];

        await db.docs.clear();
        await db.docs.bulkPut(docs);

        await (db as any).deleteExpired();

        const remainingDocs = await db.docs.toArray();
        expect(remainingDocs).toHaveLength(2);

        config.cms = true;
    });

    describe("periodic expired-document sweep", () => {
        afterEach(async () => {
            vi.useRealTimers();
            isConnected.value = false;
            initConfig({
                cms: true,
                docsIndex: "[type+postType]",
                apiUrl: "http://localhost:12345",
            });
            await initDatabase();
        });

        it("evicts expired docs on the configured interval, but only while online", async () => {
            vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
            initConfig({
                cms: false,
                docsIndex: "[type+postType]",
                apiUrl: "http://localhost:12345",
                deleteExpiredIntervalMs: 1000,
            });
            await initDatabase();
            const deleteExpired = vi.spyOn(db, "deleteExpired");

            isConnected.value = false;
            await vi.advanceTimersByTimeAsync(1000);
            expect(deleteExpired).not.toHaveBeenCalled();

            isConnected.value = true;
            await vi.advanceTimersByTimeAsync(1000);
            expect(deleteExpired).toHaveBeenCalledTimes(1);
        });

        it("does not stack sweeps when initDatabase runs again", async () => {
            vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
            initConfig({
                cms: false,
                docsIndex: "[type+postType]",
                apiUrl: "http://localhost:12345",
                deleteExpiredIntervalMs: 1000,
            });
            await initDatabase();
            await initDatabase();
            const deleteExpired = vi.spyOn(db, "deleteExpired");

            isConnected.value = true;
            await vi.advanceTimersByTimeAsync(1000);
            expect(deleteExpired).toHaveBeenCalledTimes(1);
        });
    });

    it("upgrade indexdb version by changing the docs index", async () => {
        const _v1 = await getDbVersion();

        // update db index schema
        initConfig({
            cms: false,
            docsIndex: "[type+docType+language]",
            apiUrl: "http://localhost:12345",
        });
        await initDatabase();

        const _v2 = await getDbVersion();

        expect(_v1).toBeLessThan(_v2);
    });

    describe("search stats on start", () => {
        const started = async () => {
            vi.mocked(scheduleCorpusStatsRecompute).mockClear();
            await initDatabase();
            await new Promise((resolve) => setTimeout(resolve, 50));
        };

        it("are not rescanned when they are current", async () => {
            const { recomputeCorpusStats } =
                await vi.importActual<typeof import("../fts/ftsIndexer")>("../fts/ftsIndexer");
            await recomputeCorpusStats();

            await started();

            expect(scheduleCorpusStatsRecompute).not.toHaveBeenCalled();
        });

        it("are rescanned when they are out of date", async () => {
            const { recomputeCorpusStats, markCorpusStatsStale } =
                await vi.importActual<typeof import("../fts/ftsIndexer")>("../fts/ftsIndexer");
            await recomputeCorpusStats();
            await markCorpusStatsStale();

            await started();

            expect(scheduleCorpusStatsRecompute).toHaveBeenCalled();
        });
    });

    describe("document deletion", () => {
        it("schedules a corpus stats recompute for a batch of only delete commands", async () => {
            await db.docs.bulkPut([mockEnglishContentDto]);
            vi.mocked(scheduleCorpusStatsRecompute).mockClear();

            await db.bulkPut([
                {
                    _id: "delete-cmd-only",
                    type: DocType.DeleteCmd,
                    docId: mockEnglishContentDto._id,
                    deleteReason: "deleted",
                    updatedTimeUtc: mockEnglishContentDto.updatedTimeUtc + 1,
                } as DeleteCmdDto,
            ]);

            expect(await db.get<ContentDto>(mockEnglishContentDto._id)).toBeUndefined();
            expect(scheduleCorpusStatsRecompute).toHaveBeenCalled();
        });

        it("can delete a document when receiving a delete request with reason 'deleted'", async () => {
            await db.docs.bulkPut([mockEnglishContentDto]);

            const addedDoc = await db.get<ContentDto>(mockEnglishContentDto._id);
            expect(addedDoc).toBeDefined();

            await db.bulkPut([
                {
                    _id: "delete-cmd-1",
                    type: DocType.DeleteCmd,
                    docId: mockEnglishContentDto._id,
                    deleteReason: "deleted",
                    updatedTimeUtc: mockEnglishContentDto.updatedTimeUtc + 1,
                } as DeleteCmdDto,
            ]);

            const deletedDoc = await db.get<ContentDto>(mockEnglishContentDto._id);
            expect(deletedDoc).toBeUndefined();
        });

        it("can delete a document when receiving a delete request with reason 'statusChange' in non-CMS mode", async () => {
            await db.docs.bulkPut([mockEnglishContentDto]);
            config.cms = false;

            const addedDoc = await db.get<ContentDto>(mockEnglishContentDto._id);
            expect(addedDoc).toBeDefined();

            await db.bulkPut([
                {
                    _id: "delete-cmd-1",
                    type: DocType.DeleteCmd,
                    docId: mockEnglishContentDto._id,
                    deleteReason: "statusChange",
                    updatedTimeUtc: mockEnglishContentDto.updatedTimeUtc + 1,
                } as DeleteCmdDto,
            ]);

            const deletedDoc = await db.get<ContentDto>(mockEnglishContentDto._id);
            expect(deletedDoc).toBeUndefined();
        });

        it("does not delete a document when receiving a delete request with reason 'statusChange' in CMS mode", async () => {
            await db.docs.bulkPut([mockEnglishContentDto]);
            config.cms = true;

            const addedDoc = await db.get<ContentDto>(mockEnglishContentDto._id);
            expect(addedDoc).toBeDefined();

            await db.bulkPut([
                {
                    _id: "delete-cmd-1",
                    type: DocType.DeleteCmd,
                    docId: mockEnglishContentDto._id,
                    deleteReason: "statusChange",
                    updatedTimeUtc: mockEnglishContentDto.updatedTimeUtc + 1,
                } as DeleteCmdDto,
            ]);

            const deletedDoc = await db.get<ContentDto>(mockEnglishContentDto._id);
            expect(deletedDoc).toBeDefined();
        });

        it("deletes a document when receiving a delete request with reason 'permissionChange' and the document's group membership is not in the access map", async () => {
            await db.docs.bulkPut([mockEnglishContentDto]);

            const addedDoc = await db.get<ContentDto>(mockEnglishContentDto._id);
            expect(addedDoc).toBeDefined();

            await db.bulkPut([
                {
                    _id: "delete-cmd-1",
                    type: DocType.DeleteCmd,
                    docId: mockEnglishContentDto._id,
                    deleteReason: "permissionChange",
                    newMemberOf: ["inaccessible-group"],
                    updatedTimeUtc: mockEnglishContentDto.updatedTimeUtc + 1,
                } as DeleteCmdDto,
            ]);

            const deletedDoc = await db.get<ContentDto>(mockEnglishContentDto._id);
            expect(deletedDoc).toBeUndefined();
        });

        it("does not delete a document when receiving a delete request with reason 'permissionChange' and the document's group membership is in the access map", async () => {
            await db.docs.bulkPut([mockEnglishContentDto]);

            accessMap.value = {
                "group-public-content": {
                    [DocType.Post]: { [AclPermission.View]: true, [AclPermission.CmsView]: true },
                    [DocType.Tag]: { [AclPermission.View]: true, [AclPermission.CmsView]: true },
                },
                "group-languages": {
                    [DocType.Language]: {
                        [AclPermission.View]: true,
                        [AclPermission.CmsView]: true,
                    },
                },
            };

            const addedDoc = await db.get<ContentDto>(mockEnglishContentDto._id);
            expect(addedDoc).toBeDefined();

            await db.bulkPut([
                {
                    _id: "delete-cmd-1",
                    type: DocType.DeleteCmd,
                    docType: DocType.Post,
                    docId: mockEnglishContentDto._id,
                    deleteReason: "permissionChange",
                    newMemberOf: ["group-public-content"],
                    updatedTimeUtc: mockEnglishContentDto.updatedTimeUtc + 1,
                } as DeleteCmdDto,
            ]);

            const deletedDoc = await db.get<ContentDto>(mockEnglishContentDto._id);
            expect(deletedDoc).toBeDefined();

            accessMap.value = {};
        });

        describe("stale deleteCmd timestamp guard", () => {
            const localTime = 2000;
            const olderTime = 1000;
            const equalTime = localTime;

            it("skips deleteCmd with reason 'deleted' when local doc is newer", async () => {
                await db.docs.bulkPut([{ ...mockEnglishContentDto, updatedTimeUtc: localTime }]);

                await db.bulkPut([
                    {
                        _id: "delete-cmd-stale-1",
                        type: DocType.DeleteCmd,
                        docId: mockEnglishContentDto._id,
                        deleteReason: "deleted",
                        updatedTimeUtc: olderTime,
                    } as DeleteCmdDto,
                ]);

                const doc = await db.get<ContentDto>(mockEnglishContentDto._id);
                expect(doc).toBeDefined();
                expect(doc?.updatedTimeUtc).toBe(localTime);
            });

            it("skips deleteCmd with reason 'statusChange' when local doc is newer (non-CMS)", async () => {
                config.cms = false;
                await db.docs.bulkPut([{ ...mockEnglishContentDto, updatedTimeUtc: localTime }]);

                await db.bulkPut([
                    {
                        _id: "delete-cmd-stale-2",
                        type: DocType.DeleteCmd,
                        docId: mockEnglishContentDto._id,
                        deleteReason: "statusChange",
                        updatedTimeUtc: olderTime,
                    } as DeleteCmdDto,
                ]);

                const doc = await db.get<ContentDto>(mockEnglishContentDto._id);
                expect(doc).toBeDefined();
                expect(doc?.updatedTimeUtc).toBe(localTime);
            });

            it("skips deleteCmd with reason 'permissionChange' when local doc is newer", async () => {
                await db.docs.bulkPut([{ ...mockEnglishContentDto, updatedTimeUtc: localTime }]);

                await db.bulkPut([
                    {
                        _id: "delete-cmd-stale-3",
                        type: DocType.DeleteCmd,
                        docType: DocType.Post,
                        docId: mockEnglishContentDto._id,
                        deleteReason: "permissionChange",
                        newMemberOf: ["inaccessible-group"],
                        updatedTimeUtc: olderTime,
                    } as DeleteCmdDto,
                ]);

                const doc = await db.get<ContentDto>(mockEnglishContentDto._id);
                expect(doc).toBeDefined();
                expect(doc?.updatedTimeUtc).toBe(localTime);
            });

            it("skips deleteCmd when timestamps are equal (treats ties as superseded)", async () => {
                await db.docs.bulkPut([{ ...mockEnglishContentDto, updatedTimeUtc: localTime }]);

                await db.bulkPut([
                    {
                        _id: "delete-cmd-stale-4",
                        type: DocType.DeleteCmd,
                        docId: mockEnglishContentDto._id,
                        deleteReason: "deleted",
                        updatedTimeUtc: equalTime,
                    } as DeleteCmdDto,
                ]);

                const doc = await db.get<ContentDto>(mockEnglishContentDto._id);
                expect(doc).toBeDefined();
            });

            it("applies deleteCmd when local doc is older than the deleteCmd", async () => {
                await db.docs.bulkPut([{ ...mockEnglishContentDto, updatedTimeUtc: olderTime }]);

                await db.bulkPut([
                    {
                        _id: "delete-cmd-fresh-1",
                        type: DocType.DeleteCmd,
                        docId: mockEnglishContentDto._id,
                        deleteReason: "deleted",
                        updatedTimeUtc: localTime,
                    } as DeleteCmdDto,
                ]);

                const doc = await db.get<ContentDto>(mockEnglishContentDto._id);
                expect(doc).toBeUndefined();
            });

            it("applies deleteCmd when local doc is absent (no-op without error)", async () => {
                await db.docs.delete(mockEnglishContentDto._id);

                await db.bulkPut([
                    {
                        _id: "delete-cmd-absent-1",
                        type: DocType.DeleteCmd,
                        docId: mockEnglishContentDto._id,
                        deleteReason: "deleted",
                        updatedTimeUtc: localTime,
                    } as DeleteCmdDto,
                ]);

                const doc = await db.get<ContentDto>(mockEnglishContentDto._id);
                expect(doc).toBeUndefined();
            });

            it("preserves republished content when stale statusChange deleteCmd arrives in a later sync batch (bug repro)", async () => {
                config.cms = false;
                const republishedTime = 3000;
                const staleUnpublishTime = 2000;

                // Catch-up content sync: newer republished content arrives first
                await db.bulkPut([{ ...mockEnglishContentDto, updatedTimeUtc: republishedTime }]);

                // Catch-up deleteCmd sync: stale unpublish deleteCmd arrives after
                await db.bulkPut([
                    {
                        _id: "delete-cmd-bug-repro",
                        type: DocType.DeleteCmd,
                        docId: mockEnglishContentDto._id,
                        deleteReason: "statusChange",
                        updatedTimeUtc: staleUnpublishTime,
                    } as DeleteCmdDto,
                ]);

                const doc = await db.get<ContentDto>(mockEnglishContentDto._id);
                expect(doc).toBeDefined();
                expect(doc?.updatedTimeUtc).toBe(republishedTime);
            });
        });

        it("can delete related content documents when a parent document is deleted locally through marking a document with deleteReq: 1", async () => {
            await db.docs.bulkPut([mockPostDto, mockEnglishContentDto, mockFrenchContentDto]);

            const addedDoc = await db.get<ContentDto>(mockPostDto._id);
            expect(addedDoc).toBeDefined();

            const addedContent1 = await db.get<ContentDto>(mockEnglishContentDto._id);
            expect(addedContent1).toBeDefined();

            const addedContent2 = await db.get<ContentDto>(mockFrenchContentDto._id);
            expect(addedContent2).toBeDefined();

            await db.upsert({ doc: { ...mockPostDto, deleteReq: 1 } });

            const deletedDoc = await db.get<PostDto>(mockPostDto._id);
            expect(deletedDoc).toBeUndefined();

            const deletedContent1 = await db.get<ContentDto>(mockEnglishContentDto._id);
            expect(deletedContent1).toBeUndefined();

            const deletedContent2 = await db.get<ContentDto>(mockFrenchContentDto._id);
            expect(deletedContent2).toBeUndefined();
        });
    });

    describe("docs deleted by command", () => {
        const listener = vi.fn();
        let unsubscribe: () => void;

        const deleteCmd = (docId: string, overrides: Partial<DeleteCmdDto> = {}) =>
            ({
                _id: `delete-cmd-${docId}`,
                type: DocType.DeleteCmd,
                docId,
                docType: DocType.Content,
                deleteReason: DeleteReason.Deleted,
                updatedTimeUtc: mockEnglishContentDto.updatedTimeUtc + 1,
                memberOf: ["group-public-content"],
                ...overrides,
            }) as DeleteCmdDto;

        beforeEach(() => {
            config.cms = false;
            listener.mockReset();
            unsubscribe = onDocsDeletedByCommand(listener);
        });

        afterEach(() => {
            unsubscribe();
            config.cms = true;
            accessMap.value = {};
        });

        it("reports a removed document with the parent and language of the stored copy", async () => {
            await db.bulkPut([deleteCmd(mockEnglishContentDto._id)]);

            expect(listener).toHaveBeenCalledTimes(1);
            expect(listener).toHaveBeenCalledWith([
                {
                    docId: mockEnglishContentDto._id,
                    docType: DocType.Content,
                    deleteReason: DeleteReason.Deleted,
                    parentId: mockEnglishContentDto.parentId,
                    parentType: DocType.Post,
                    language: "lang-eng",
                },
            ]);
        });

        it("omits the fields the stored copy does not carry", async () => {
            await db.bulkPut([
                deleteCmd(mockPostDto._id, {
                    docType: DocType.Post,
                    deleteReason: DeleteReason.StatusChange,
                    updatedTimeUtc: mockPostDto.updatedTimeUtc + 1,
                }),
            ]);

            expect(listener).toHaveBeenCalledWith([
                {
                    docId: mockPostDto._id,
                    docType: DocType.Post,
                    deleteReason: DeleteReason.StatusChange,
                },
            ]);
        });

        it("reports the groups a permission change moves the document to", async () => {
            await db.bulkPut([
                deleteCmd(mockEnglishContentDto._id, {
                    deleteReason: DeleteReason.PermissionChange,
                    newMemberOf: ["inaccessible-group"],
                }),
            ]);

            expect(listener).toHaveBeenCalledWith([
                expect.objectContaining({
                    docId: mockEnglishContentDto._id,
                    deleteReason: DeleteReason.PermissionChange,
                    newMemberOf: ["inaccessible-group"],
                }),
            ]);
        });

        it("reports a batch once, and a document named by two commands once", async () => {
            await db.bulkPut([
                deleteCmd(mockEnglishContentDto._id),
                { ...deleteCmd(mockEnglishContentDto._id), _id: "delete-cmd-duplicate" },
                deleteCmd(mockFrenchContentDto._id, {
                    deleteReason: DeleteReason.PermissionChange,
                    newMemberOf: ["inaccessible-group"],
                }),
            ]);

            expect(listener).toHaveBeenCalledTimes(1);
            expect(listener.mock.calls[0][0].map((d: { docId: string }) => d.docId)).toEqual([
                mockEnglishContentDto._id,
                mockFrenchContentDto._id,
            ]);
        });

        it("does not report a command that matches no stored document", async () => {
            await db.bulkPut([deleteCmd("content-not-stored")]);

            expect(listener).not.toHaveBeenCalled();
        });

        it("does not report a command superseded by a newer stored copy", async () => {
            await db.bulkPut([
                deleteCmd(mockEnglishContentDto._id, {
                    updatedTimeUtc: mockEnglishContentDto.updatedTimeUtc,
                }),
            ]);

            expect(await db.get(mockEnglishContentDto._id)).toBeDefined();
            expect(listener).not.toHaveBeenCalled();
        });

        it("reports only the applied command in a batch that also holds a superseded one", async () => {
            await db.bulkPut([
                deleteCmd(mockEnglishContentDto._id),
                deleteCmd(mockFrenchContentDto._id, {
                    updatedTimeUtc: mockFrenchContentDto.updatedTimeUtc,
                }),
            ]);

            expect(listener).toHaveBeenCalledTimes(1);
            expect(listener.mock.calls[0][0].map((d: { docId: string }) => d.docId)).toEqual([
                mockEnglishContentDto._id,
            ]);
            expect(await db.get(mockEnglishContentDto._id)).toBeUndefined();
            expect(await db.get(mockFrenchContentDto._id)).toBeDefined();
        });

        it("reports once when the batch is retried after a transient write error", async () => {
            const spy = vi
                .spyOn(db.docs, "bulkPut")
                .mockRejectedValueOnce(new DOMException("Transaction aborted", "AbortError"));

            try {
                await db.bulkPut([
                    deleteCmd(mockEnglishContentDto._id),
                    { ...mockPostDto, updatedTimeUtc: mockPostDto.updatedTimeUtc + 1 },
                ]);

                expect(spy).toHaveBeenCalledTimes(2);
                expect(listener).toHaveBeenCalledTimes(1);
                expect(listener.mock.calls[0][0].map((d: { docId: string }) => d.docId)).toEqual([
                    mockEnglishContentDto._id,
                ]);
            } finally {
                spy.mockRestore();
            }
        });

        it("does not report a command the client does not act on", async () => {
            config.cms = true;

            await db.bulkPut([
                deleteCmd(mockEnglishContentDto._id, { deleteReason: DeleteReason.StatusChange }),
                deleteCmd(mockFrenchContentDto._id, { deleteReason: DeleteReason.SlugChange }),
            ]);

            expect(await db.get(mockEnglishContentDto._id)).toBeDefined();
            expect(listener).not.toHaveBeenCalled();
        });

        it("does not report an expired document dropped by bulkPut", async () => {
            await db.bulkPut([{ ...mockEnglishContentDto, expiryDate: Date.now() - 1000 }]);

            expect(await db.get(mockEnglishContentDto._id)).toBeUndefined();
            expect(listener).not.toHaveBeenCalled();
        });

        it("does not report deleteExpired", async () => {
            await db.docs.put({ ...mockEnglishContentDto, expiryDate: Date.now() - 1000 });

            await db.deleteExpired();

            expect(await db.get(mockEnglishContentDto._id)).toBeUndefined();
            expect(listener).not.toHaveBeenCalled();
        });

        it("does not report deleteRevoked", async () => {
            accessMap.value = {
                "group-unrelated": { [DocType.Post]: { [AclPermission.View]: true } },
            };

            await db.deleteRevoked();

            expect(await db.get(mockPostDto._id)).toBeUndefined();
            expect(listener).not.toHaveBeenCalled();
        });

        it("does not report purge", async () => {
            await db.purge();

            expect(await db.docs.count()).toBe(0);
            expect(listener).not.toHaveBeenCalled();
        });

        it("stops reporting once unsubscribed", async () => {
            unsubscribe();

            await db.bulkPut([deleteCmd(mockEnglishContentDto._id)]);

            expect(listener).not.toHaveBeenCalled();
        });

        it("keeps notifying other listeners and finishes the batch when one throws", async () => {
            const error = vi.spyOn(console, "error").mockImplementation(() => {});
            const other = vi.fn();
            const unsubscribeThrowing = onDocsDeletedByCommand(() => {
                throw new Error("listener failed");
            });
            const unsubscribeOther = onDocsDeletedByCommand(other);

            try {
                await db.bulkPut([
                    deleteCmd(mockEnglishContentDto._id),
                    { ...mockPostDto, updatedTimeUtc: mockPostDto.updatedTimeUtc + 1 },
                ]);

                expect(other).toHaveBeenCalledTimes(1);
                expect(error).toHaveBeenCalled();
                expect((await db.get(mockPostDto._id))?.updatedTimeUtc).toBe(
                    mockPostDto.updatedTimeUtc + 1,
                );
            } finally {
                unsubscribeThrowing();
                unsubscribeOther();
                error.mockRestore();
            }
        });
    });
});
