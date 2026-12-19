import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db, mangoCompile, type ContentDto } from "luminary-shared";
import { mockEnglishContentDto } from "@/tests/mockdata";
import {
    activityArticleSelector,
    findActivityArticle,
    hasArticleHistory,
    isArticleLiked,
    toggleArticleLike,
} from "../articleIdentity";
import { hasUserActivity, recordUserActivity } from "../store";

describe("regrouped article activity identities", () => {
    const moved = {
        ...mockEnglishContentDto,
        parentId: "new-parent",
        previousParentIds: ["old-parent"],
    } as ContentDto;
    beforeEach(async () => {
        await db.userActivity.clear();
        await db.localChanges.clear();
    });

    it("matches former identities in the offline Mango query, including repeated moves", () => {
        const matches = mangoCompile(activityArticleSelector(["old-parent"]));
        expect(matches(moved)).toBe(true);
        expect(matches({ ...moved, previousParentIds: undefined })).toBe(false);
        expect(matches({ ...moved, parentId: "old-parent" })).toBe(true);
        expect(mangoCompile(activityArticleSelector([]))(moved)).toBe(false);
        expect(hasArticleHistory(moved, new Set(["old-parent"]))).toBe(true);
    });

    it("prefers remaining original translations and otherwise follows the move", () => {
        const original = { ...mockEnglishContentDto, parentId: "old-parent" };
        expect(findActivityArticle([moved, original], "old-parent")).toBe(original);
        expect(findActivityArticle([moved], "old-parent")).toBe(moved);
        expect(findActivityArticle([moved], "unrelated")).toBeUndefined();
    });

    it("shows the old like and removes its saved identity when the reader unlikes the moved article", async () => {
        await recordUserActivity({ type: "liked", parentId: "old-parent" });
        expect(await isArticleLiked(moved)).toBe(true);
        expect(await toggleArticleLike(moved)).toBe(false);
        expect(await hasUserActivity({ type: "liked", parentId: "old-parent" })).toBe(false);
        expect(await isArticleLiked(moved)).toBe(false);
        expect(await toggleArticleLike(moved)).toBe(true);
        expect(await hasUserActivity({ type: "liked", parentId: "new-parent" })).toBe(true);
    });
});
