import {
    BadRequestException,
    ConflictException,
    ServiceUnavailableException,
} from "@nestjs/common";
import type { DbService } from "../db/db.service";
import { DocType } from "../enums";

/** Private sidecar variant; deliberately absent from the public SidecarType enum. */
type ArticleLock = {
    _id: string;
    _rev?: string;
    type: DocType.Sidecar;
    parentId: string;
    sidecarType: "editorialMutationLock";
    retiredInto?: string;
    retiredBy?: string;
    data: { owner?: string; startedTimeUtc?: number };
};

/** Transient coordination failures keep ordinary client edits queued for retry. */
export class ArticleMutationUnavailable extends ServiceUnavailableException {}

/** Permanent guard against stale clients recreating or linking to a removed source parent. */
export async function retireArticle(
    db: DbService,
    id: string,
    owner: string,
    destination?: string,
) {
    const key = `sidecar-${id}-editorialMutationLock`;
    const current = (await db.getDoc(key)).docs?.[0] as ArticleLock;
    if (current?.data.owner !== owner)
        throw new ArticleMutationUnavailable(
            "Article cleanup no longer owns its write lock. Reload before retrying.",
        );
    if (!destination && current.retiredBy !== owner) return;
    if (destination && current.retiredInto === destination && current.retiredBy === owner) return;
    const next = { ...current };
    if (destination) {
        next.retiredInto = destination;
        next.retiredBy = owner;
    } else {
        delete next.retiredInto;
        delete next.retiredBy;
    }
    await db.insertDoc(next, 0);
}

/**
 * Durable, non-expiring locks coordinate API instances. Locks are never stolen, even by
 * another attempt at the same proposal. A crashed writer requires operator recovery after
 * draining the API; expiring a lock could let an older writer resume during deletion.
 */
export async function withArticleMutationLocks<T>(
    db: DbService,
    ids: string[],
    owner: string,
    task: () => Promise<T>,
): Promise<T> {
    const keys = [...new Set(ids.filter(Boolean))].sort();
    if (keys.length > 256)
        throw new BadRequestException(
            "This change touches more than 256 article references. Review it as smaller changes.",
        );
    const held: string[] = [];
    try {
        for (const id of keys) {
            const key = `sidecar-${id}-editorialMutationLock`;
            let existing: ArticleLock;
            try {
                existing = (await db.getDoc(key)).docs?.[0] as ArticleLock;
            } catch {
                throw new ArticleMutationUnavailable(
                    "Article coordination is unavailable. Retry the saved change later.",
                );
            }
            if (
                existing &&
                (existing.type !== DocType.Sidecar ||
                    existing.sidecarType !== "editorialMutationLock")
            )
                throw new ArticleMutationUnavailable(
                    "An article cannot be locked safely. An administrator must check its write lock.",
                );
            if (existing?.data.owner)
                throw new ArticleMutationUnavailable(
                    "An article is being changed or has an interrupted change. Reload before retrying; an administrator may need to recover its write lock.",
                );
            if (existing?.retiredInto && existing.retiredBy !== owner)
                throw new ConflictException(
                    "This article was regrouped and cannot be recreated or referenced. Reload the article list.",
                );
            held.push(key);
            if (!existing?.data.owner) {
                const lock: ArticleLock = {
                    ...existing,
                    _id: key,
                    ...(existing?._rev ? { _rev: existing._rev } : {}),
                    type: DocType.Sidecar,
                    parentId: id,
                    sidecarType: "editorialMutationLock",
                    data: { owner, startedTimeUtc: Date.now() },
                };
                try {
                    await db.insertDoc(lock, 0);
                } catch {
                    throw new ArticleMutationUnavailable(
                        "Another article change may be in progress. Retry the saved change later.",
                    );
                }
            }
        }
        return await task();
    } finally {
        // A failed release retains the lock. Never silently admit a second writer.
        let failed = false;
        for (const key of held.reverse()) {
            try {
                const current = (await db.getDoc(key)).docs?.[0] as ArticleLock;
                if (current?.data.owner === owner) await db.insertDoc({ ...current, data: {} }, 0);
            } catch {
                failed = true;
            }
        }
        if (failed)
            throw new ArticleMutationUnavailable(
                "The change outcome needs checking and an article lock could not be released. Reload the proposal; an administrator may need to recover the lock.",
            );
    }
}
