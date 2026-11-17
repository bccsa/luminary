/**
 * One-time move of activity that predates this database: likes from `userPreferences`
 * (localStorage), highlights from the shared `luminaryInternals` store and the seen ids
 * recommendations used to keep in localStorage.
 *
 * Neither pass ever overwrites a row already present here: a recorded activity is the more
 * recent truth, so a stale source entry must not revive something the user has since removed.
 */

import {
    db,
    config,
    DocType,
    HttpReq,
    isConnected,
    type BaseDocumentDto,
    type HighlightRange,
    type UserActivityEntry,
    type Uuid,
} from "luminary-shared";
import { getHighlightRanges, getLegacyHighlightHtml } from "@/recommendation/highlightStore";
import { rangesFromLegacyHtml } from "@/util/highlightRanges";
import { userActivityId, userActivityVersion } from "./store";
import {
    getSourceUserActivityDocs,
    isUserActivitySourceEnabled,
    upsertSourceUserActivityDoc,
} from "./source";

function legacyRangesOfPayload(payload: unknown): HighlightRange[] {
    if (!payload || typeof payload !== "object" || !("ranges" in payload)) return [];
    const parsed = getHighlightRanges(payload);
    return parsed ?? [];
}

/** A like as `userPreferences` stored it. */
export type LegacyLike = { id: Uuid; ts: number };

// Separate from the earlier likes/article-highlight migration already run by existing installs.
export const USER_ACTIVITY_MIGRATION_KEY = "userActivityPassagesMigrated";

/**
 * Resolve missing content in bounded requests. Only a valid response proves that an absent
 * content doc is gone; transport errors leave its highlights available for the next start.
 */
async function lookupMissingContent(ids: string[]): Promise<{
    docs: BaseDocumentDto[];
    checked: Set<string>;
}> {
    const docs: BaseDocumentDto[] = [];
    const checked = new Set<string>();
    if (!isConnected.value || !ids.length) return { docs, checked };

    const http = new HttpReq(config.apiUrl || "");
    for (let offset = 0; offset < ids.length; offset += 100) {
        const batch = ids.slice(offset, offset + 100);
        const response = await http.post("query", {
            selector: { type: DocType.Content, _id: { $in: batch } },
            limit: batch.length,
            identifier: "highlightMigration",
        });
        if (!response || !Array.isArray(response.docs)) continue;
        docs.push(...response.docs);
        batch.forEach((id) => checked.add(id));
    }
    return { docs, checked };
}

/** Write the rows the database does not already hold, and report how many were added. */
async function addMissing(rows: UserActivityEntry[]): Promise<number> {
    if (!rows.length) return 0;

    if (isUserActivitySourceEnabled()) {
        const existing = await getSourceUserActivityDocs(rows.map((row) => row._id));
        const missing = rows.filter((_, i) => existing[i] === undefined);

        for (const row of missing) {
            await upsertSourceUserActivityDoc({
                _id: row._id,
                type: DocType.UserActivity,
                activityType: row.type,
                parentId: row.parentId,
                contentId: row.contentId,
                activityTimeUtc: row.updatedTimeUtc,
                updatedTimeUtc: row.updatedTimeUtc,
                deleted: row.deleted,
                payload: row.payload,
                memberOf: ["*"],
            });
        }

        if (missing.length) userActivityVersion.value++;
        return missing.length;
    }

    const existing = await db.userActivity.bulkGet(rows.map((row) => row._id));
    const missing = rows.filter((_, i) => existing[i] === undefined);

    if (missing.length) {
        await db.userActivity.bulkPut(missing);
        userActivityVersion.value++;
    }
    return missing.length;
}

/** Likes already store the post id, so they convert directly. The caller clears the source. */
export async function migrateLikesToUserActivity(likes?: LegacyLike[]): Promise<number> {
    if (!likes?.length) return 0;

    return addMissing(
        likes.map((like) => ({
            _id: userActivityId({ type: "liked", parentId: like.id }),
            type: "liked",
            parentId: like.id,
            updatedTimeUtc: like.ts,
        })),
    );
}

/**
 * Highlights are stored per translation. Entries written since the post was stored with them
 * carry it; older ones are matched to local Content docs, then looked up remotely once.
 * Offline or failed lookups keep unresolved entries for the next start. A successful lookup
 * drops entries that still cannot be resolved. Migrated entries leave the legacy store.
 */
export async function migrateHighlightsToUserActivity(): Promise<number> {
    const stored = await db.getLuminaryInternals("highlights");
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return 0;

    const entries = Object.entries(stored as Record<string, unknown>)
        .map(([contentId, value]) => ({ contentId, ranges: rangesOf(value), value }))
        .filter((entry) => entry.ranges.length > 0);

    if (!entries.length) {
        await db.luminaryInternals.delete("highlights");
        return 0;
    }

    const contentDocs = await db.docs.bulkGet(entries.map((entry) => entry.contentId));
    const missingIds = entries
        .filter((entry, i) => !parentIdOf(entry.value) && !contentDocs[i]?.parentId)
        .map((entry) => entry.contentId);
    const remote = await lookupMissingContent(missingIds);
    const remoteParents = new Map(remote.docs.map((doc) => [doc._id, doc.parentId]));

    const rows = entries
        .map((entry, i) => ({
            entry,
            parentId:
                parentIdOf(entry.value) ??
                (contentDocs[i] as BaseDocumentDto | undefined)?.parentId ??
                remoteParents.get(entry.contentId),
        }))
        .filter((row): row is { entry: (typeof entries)[number]; parentId: Uuid } => !!row.parentId)
        .map(({ entry, parentId }) => ({
            parentId,
            contentId: entry.contentId,
            updatedTimeUtc: updatedAtOf(entry.value),
            ranges: entry.ranges,
        }))
        .flatMap(({ parentId, contentId, updatedTimeUtc, ranges }) =>
            ranges.map((range) => ({
                _id: userActivityId({ type: "highlighted", contentId, parentId, range }),
                type: "highlighted" as const,
                contentId,
                parentId,
                // Entries predating timestamps sort last rather than claiming to be new.
                updatedTimeUtc,
                payload: { range },
            })),
        );

    const added = await addMissing(rows);

    // Keep only unresolved entries (missing parent/content); remove key when fully migrated.
    const unresolved = entries.filter((_, i) => {
        const row = contentDocs[i] as BaseDocumentDto | undefined;
        return (
            !parentIdOf(entries[i].value) &&
            !row?.parentId &&
            !remote.checked.has(entries[i].contentId)
        );
    });
    if (!unresolved.length) {
        await db.luminaryInternals.delete("highlights");
    } else {
        await db.setLuminaryInternals(
            "highlights",
            Object.fromEntries(unresolved.map((entry) => [entry.contentId, entry.value])),
        );
    }

    return added;
}

/** Expand legacy one-row-per-content highlights into one-row-per-passage rows. */
export async function migrateLegacyHighlightRowsToPassages(): Promise<number> {
    const legacy = await db.userActivity
        .where("type")
        .equals("highlighted")
        .filter(
            (row) =>
                !row.deleted && !!row.contentId && legacyRangesOfPayload(row.payload).length > 0,
        )
        .toArray();

    if (!legacy.length) return 0;

    let added = 0;

    for (const row of legacy) {
        const ranges = legacyRangesOfPayload(row.payload);
        const expanded = ranges.map((range) => ({
            _id: userActivityId({
                type: "highlighted",
                contentId: row.contentId as Uuid,
                parentId: row.parentId,
                range,
            }),
            type: "highlighted" as const,
            contentId: row.contentId,
            parentId: row.parentId,
            updatedTimeUtc: row.updatedTimeUtc,
            payload: { range },
        }));

        added += await addMissing(expanded);
        await db.userActivity.delete(row._id);
    }

    return added;
}

/** Reads either stored shape, converting a legacy HTML snapshot to ranges over its own text. */
function rangesOf(value: unknown): HighlightRange[] {
    const ranges = getHighlightRanges(value);
    if (ranges?.length) return ranges;

    const html = getLegacyHighlightHtml(value);
    return html ? rangesFromLegacyHtml(html) : [];
}

/** The post stored with the entry, for highlights written since it was carried. */
function parentIdOf(value: unknown): Uuid | undefined {
    if (value && typeof value === "object" && "parentId" in value) {
        const parentId = (value as { parentId: unknown }).parentId;
        if (typeof parentId === "string" && parentId) return parentId;
    }
    return undefined;
}

function updatedAtOf(value: unknown): number {
    if (value && typeof value === "object" && "updatedAt" in value) {
        const updatedAt = (value as { updatedAt: unknown }).updatedAt;
        if (typeof updatedAt === "number" && Number.isFinite(updatedAt)) return updatedAt;
    }
    return 0;
}

/** Key the recommendations' seen ids were stored under before they moved to `viewed` rows. */
const LEGACY_SEEN_KEY = "seenArticleIds";

/**
 * Seen ids are per translation, `viewed` rows per post, so each id is matched to its Content
 * document for the post. An id whose document is not local is dropped: the key is removed after
 * the first run, which is what makes this a one-time move. Rows are dated 0 because the source
 * has no timestamps, which keeps them below real history and first in line for the `viewed` cap.
 */
export async function migrateSeenToUserActivity(): Promise<number> {
    let ids: unknown;
    try {
        ids = JSON.parse(localStorage.getItem(LEGACY_SEEN_KEY) ?? "null");
    } catch {
        ids = null;
    }
    if (!Array.isArray(ids)) {
        localStorage.removeItem(LEGACY_SEEN_KEY);
        return 0;
    }

    const contentIds = ids.filter((id): id is Uuid => typeof id === "string" && !!id);
    const docs = (await db.docs.bulkGet(contentIds)) as (BaseDocumentDto | undefined)[];

    const parentIds = new Set(docs.flatMap((doc) => (doc?.parentId ? [doc.parentId] : [])));

    const added = await addMissing(
        [...parentIds].map((parentId) => ({
            _id: userActivityId({ type: "viewed", parentId }),
            type: "viewed" as const,
            parentId,
            updatedTimeUtc: 0,
        })),
    );

    localStorage.removeItem(LEGACY_SEEN_KEY);
    return added;
}

/** Both passes, for the app to run once. */
export async function migrateToUserActivity(likes?: LegacyLike[]): Promise<void> {
    await migrateLegacyHighlightRowsToPassages();
    await migrateLikesToUserActivity(likes);
    await migrateHighlightsToUserActivity();
}

/** Run the passage migration even on devices that completed the earlier migration. */
export async function migrateUserActivityOnStartup(likes?: LegacyLike[]): Promise<void> {
    if (localStorage.getItem(USER_ACTIVITY_MIGRATION_KEY)) return;
    await migrateToUserActivity(likes);
    if (!(await db.getLuminaryInternals("highlights"))) {
        localStorage.setItem(USER_ACTIVITY_MIGRATION_KEY, "true");
    }
}
