import type { ContentDto, MangoSelector } from "luminary-shared";
import { hasUserActivity, recordUserActivity, removeUserActivity } from "./store";

/** Current and former article IDs carried by a permission-filtered translation. */
export function activityArticleIds(content: ContentDto): string[] {
    return [...new Set([content.parentId, ...(content.previousParentIds ?? [])])];
}

/** Preserve parent-only likes and history without rewriting the reader's saved records. */
export function activityArticleSelector(ids: string[]): MangoSelector {
    if (!ids.length) return { parentId: { $in: [] } };
    return {
        $or: [{ parentId: { $in: ids } }, { previousParentIds: { $elemMatch: { $in: ids } } }],
    };
}

/** Prefer a surviving original article, then follow its reviewed regrouping history. */
export function findActivityArticle(
    content: ContentDto[],
    parentId: string,
): ContentDto | undefined {
    return (
        content.find((doc) => doc.parentId === parentId) ??
        content.find((doc) => doc.previousParentIds?.includes(parentId))
    );
}

/** Treat history attached to a former article ID as history of the regrouped article. */
export function hasArticleHistory(content: ContentDto, ids: Set<string>): boolean {
    return activityArticleIds(content).some((id) => ids.has(id));
}

export async function isArticleLiked(content: ContentDto): Promise<boolean> {
    const likes = await Promise.all(
        activityArticleIds(content).map((parentId) => hasUserActivity({ type: "liked", parentId })),
    );
    return likes.some(Boolean);
}

/** Removing a like clears former identities too, so it stays removed after reopening. */
export async function toggleArticleLike(content: ContentDto): Promise<boolean> {
    const liked = await isArticleLiked(content);
    if (liked) {
        for (const parentId of activityArticleIds(content)) {
            if (await hasUserActivity({ type: "liked", parentId }))
                await removeUserActivity({ type: "liked", parentId });
        }
    } else await recordUserActivity({ type: "liked", parentId: content.parentId });
    return !liked;
}
