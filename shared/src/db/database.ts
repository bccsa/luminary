import { isUserActivityType } from "../userActivity";
import Dexie, { Collection, IndexableType, type Table } from "dexie";
import {
    AckStatus,
    AclPermission,
    BaseDocumentDto,
    ChangeReqAckDto,
    ContentDto,
    DeleteCmdDto,
    DeleteReason,
    DocType,
    LocalChangeDto,
    PublishStatus,
    TagDto,
    TagType,
    UserActivityEntry,
    Uuid,
} from "../types";
import { corpusStatsNeedRecompute, scheduleCorpusStatsRecompute } from "../fts/ftsIndexer";
import { ref, toRaw, watch, type Ref } from "vue";
import { DateTime } from "luxon";
import { v4 as uuidv4 } from "uuid";
import { filterAsync, someAsync } from "../util/asyncArray";
import { isDeleteCmdSuperseded } from "./deleteCmdStaleness";
import { watchValue } from "../util/watchValue";
import { accessMap, getAccessibleGroups, verifyAccess } from "../permissions/permissions";
import { config, getDeleteExpiredIntervalMs } from "../config";
import { isConnected } from "../socket/socketio";
import { changeReqErrors, changeReqInfo, changeReqWarnings } from "../config";
import { cloneDeep } from "lodash-es";
import { retryOnTransientIndexedDbError } from "./transientRetry";
import { reportError } from "../diagnostics";
import type { SyncListEntry } from "../api/sync/types";

const DEFAULT_DB_NAME: string = "luminary-db";
const DEFAULT_DB_INDEX_KEY = "dexie.dbIndex";
const DEFAULT_SYNC_LIST_KEY = "syncList";

/**
 * Whether the stored copy already holds this doc version. The API sets a new `updatedTimeUtc` on
 * every write, so an equal timestamp means an identical doc.
 */
const isSameDoc = (stored: BaseDocumentDto | undefined, doc: BaseDocumentDto): boolean =>
    stored !== undefined && stored.updatedTimeUtc === doc.updatedTimeUtc;

/** The access map `deleteRevoked` last completed against, kept in luminaryInternals. */
const RECONCILED_ACCESS_MAP_KEY = "reconciledAccessMap";
let reconciledAccessMap: string | undefined;

type LuminaryInternals = {
    id: string;
    value: any;
};

/**
 * A row in the `retention` side table: the keep-alive deadline for a below-cutoff
 * Content doc, or a pin keyed apart from the doc's own id. Stored
 * separately from `docs` so stamping never rewrites a document (no liveQuery self-churn
 * / corpus recompute) and a sync/socket doc-rewrite can't clobber the stamp. See `db/retention.ts`.
 */
export type RetentionEntry = {
    docId: string;
    retainUntil: number;
};

/**
 * A stored document removed by an incoming delete command. The parent and language fields are
 * read from the stored copy, so they are present only when that copy carried them.
 */
export type DocDeletedByCommand = {
    docId: Uuid;
    docType: BaseDocumentDto["type"];
    deleteReason: DeleteReason;
    parentId?: Uuid;
    parentType?: DocType;
    language?: Uuid;
    /** The groups the document moved to, when the command carries them (a permission change). */
    newMemberOf?: Uuid[];
};

export type DocsDeletedByCommandListener = (deleted: DocDeletedByCommand[]) => void;

const docsDeletedByCommandListeners = new Set<DocsDeletedByCommandListener>();

/**
 * Be told when `db.bulkPut` applies delete commands that remove stored documents, once per
 * batch. Local clean-up (`purge`, `deleteExpired`, `deleteRevoked`, retention eviction) is
 * not reported, so a document reported here was removed at the server's instruction.
 * Returns a function that unregisters the listener.
 */
export function onDocsDeletedByCommand(listener: DocsDeletedByCommandListener): () => void {
    docsDeletedByCommandListeners.add(listener);
    return () => docsDeletedByCommandListeners.delete(listener);
}

function notifyDocsDeletedByCommand(deleted: DocDeletedByCommand[]): void {
    for (const listener of Array.from(docsDeletedByCommandListeners)) {
        try {
            listener(deleted);
        } catch (e) {
            reportError(e, { area: "db", op: "docs-deleted-by-command-listener" });
        }
    }
}

type dbIndex = {
    docs: string;
    localChanges: string;
    luminaryInternals: string;
    retention: string;
    userActivity?: string;
};

type DatabaseOptions = {
    name?: string;
    indexStorageKey?: string;
    syncListKey?: string;
    requestPersistentStorage?: boolean;
    includeUserActivityTable?: boolean;
    quietAcks?: boolean;
};

export type OpenDatabaseOptions = {
    name: string;
    docsIndex?: string;
    indexStorageKey?: string;
    syncListKey?: string;
    requestPersistentStorage?: boolean;
    includeUserActivityTable?: boolean;
    quietAcks?: boolean;
};

export type QueryOptions = {
    filterOptions?: {
        /**
         * Only return top level tags (i.e. tags that are not tagged with other tags of the same tag type).
         * Not applicable to post queries
         */
        topLevelOnly?: boolean;
        /**
         * Only return pinned or unpinned tags
         * Not applicable to post queries
         */
        pinned?: boolean;
        /**
         * Limit the results to the specified number
         */
        limit?: number;
        /**
         * Only return documents of the specified DocType.
         * When used with tagsWhereTagType(), this option is used when calculating the newest content publish date per tag.
         */
        docType?: DocType.Post | DocType.Tag;
    };
    /**
     * Sort options are only applicable to Post and Tag queries.
     */
    sortOptions?: {
        /**
         * Sort by publishDate.
         */
        sortBy?: "publishDate" | "title";
        /**
         * Sort in ascending or descending order.
         */
        sortOrder?: "asc" | "desc";
    };
    /**
     * Optionally set the language ID
     */
    languageId?: Uuid;
};

/**
 * Upsert Options
 */
export type UpsertOptions<T> = {
    /**
     * The document to upsert
     */
    doc: T;
    /**
     * If true, the entry in the local changes table will be overwritten with the new change
     */
    overwriteLocalChanges?: boolean;
    /**
     * Only update the local changes database (used for sending changes to the API), and do not update the docs table
     */
    localChangesOnly?: boolean;
};

class Database extends Dexie {
    docs!: Table<BaseDocumentDto>;
    localChanges!: Table<Partial<LocalChangeDto>>; // Partial because it includes id which is only set after saving
    luminaryInternals!: Table<LuminaryInternals>;
    retention!: Table<RetentionEntry>;
    userActivity!: Table<UserActivityEntry>;
    private readonly indexStorageKey: string;
    private syncListKey: string;
    private readonly legacySyncListKey: string;
    private cursorSelection: Promise<void> = Promise.resolve();
    private syncGeneration = 0;
    private readonly quietAcks: boolean;
    private readonly includeUserActivityTable: boolean;
    private readonly isDefaultInstance: boolean;

    // In-memory (not persisted) acknowledgements for callers awaiting the real server ack
    // of a queued local change — see `upsert` and `waitForLocalChangeAck`.
    private localChangeAcks = new Map<
        number,
        {
            promise: Promise<ChangeReqAckDto>;
            resolve: (ack: ChangeReqAckDto) => void;
            settled: boolean;
            transient: boolean;
        }
    >();

    private getOrCreateLocalChangeAck(localChangeId: number) {
        const existing = this.localChangeAcks.get(localChangeId);
        if (existing) return existing;

        let resolve!: (ack: ChangeReqAckDto) => void;
        const promise = new Promise<ChangeReqAckDto>((resolver) => {
            resolve = resolver;
        });
        const entry = { promise, resolve, settled: false, transient: false };
        this.localChangeAcks.set(localChangeId, entry);
        return entry;
    }

    private settleLocalChangeAck(localChangeId: number, ack: ChangeReqAckDto, transient = false) {
        // Creating a settled entry here deliberately parks an ack that beats the caller's
        // waitForLocalChangeAck registration. A later waiter receives the same promise.
        let entry = this.getOrCreateLocalChangeAck(localChangeId);
        // A disconnect/retry failure ends the current UI wait but is not the server's final
        // verdict. If the queued change later receives a real ack, replace the parked transient
        // result so any late caller observes the authoritative outcome.
        if (entry.settled && entry.transient && !transient) {
            this.localChangeAcks.delete(localChangeId);
            entry = this.getOrCreateLocalChangeAck(localChangeId);
        }
        if (!entry.settled) {
            entry.settled = true;
            entry.transient = transient;
            entry.resolve(ack);
        }

        // Keep late callers working while bounding retained history. Never evict an ack
        // that is still pending; Map insertion order matches the monotonic local ids.
        if (this.localChangeAcks.size > 100) {
            for (const [id, candidate] of Array.from(this.localChangeAcks.entries())) {
                if (this.localChangeAcks.size <= 100) break;
                // Keep the ack being parked by this call until upsert/waitForLocalChangeAck
                // has had a chance to observe it; prune older settled history first.
                if (id !== localChangeId && candidate.settled) this.localChangeAcks.delete(id);
            }
        }
    }

    /**
     * Luminary Shared Database class
     * @param dbVersion - Current Dexie DB version
     * @param docsIndex - App specific Index
     */
    constructor(dbVersion: number, docsIndex: string, options: DatabaseOptions = {}) {
        const name = options.name ?? DEFAULT_DB_NAME;
        super(name);
        this.indexStorageKey = options.indexStorageKey ?? `${DEFAULT_DB_INDEX_KEY}:${name}`;
        this.syncListKey = options.syncListKey ?? DEFAULT_SYNC_LIST_KEY;
        this.legacySyncListKey = this.syncListKey;
        this.quietAcks = options.quietAcks ?? false;
        this.includeUserActivityTable =
            options.includeUserActivityTable ?? name === DEFAULT_DB_NAME;
        this.isDefaultInstance = name === DEFAULT_DB_NAME;

        if (options.requestPersistentStorage ?? this.isDefaultInstance) {
            this.requestIndexDbPersistent();
        }

        const index: string = concatIndex(
            "_id,type,parentType,language,expiryDate,parentId,publishDate,[type+tagType],*fts",
            docsIndex,
        ); // Concatenate and compact app specific indexed fields with shared library indexed fields
        const dbIndex: dbIndex = {
            docs: index,
            localChanges: "++id, reqId, docId, status",
            luminaryInternals: "id",
            retention: "docId, retainUntil",
        };
        if (this.includeUserActivityTable) {
            dbIndex.userActivity =
                "_id, type, parentId, contentId, updatedTimeUtc, [type+updatedTimeUtc]";
        }

        const version: number = bumpDBVersion(
            (dbVersion >= 10 && dbVersion / 10) || 1,
            localStorage.getItem(this.indexStorageKey) || "{}",
            dbIndex,
            this.indexStorageKey,
        );

        this.version(version).stores(dbIndex);
    }

    /**
     * Request persistent storage for the database (to be called on load)
     */
    async requestIndexDbPersistent() {
        const isPersistent =
            navigator?.storage?.persisted && (await navigator?.storage?.persisted());

        if (!isPersistent) {
            navigator?.storage?.persist().then((granted) => {
                if (granted) {
                    console.log("Permission to change storage persistence was granted");
                } else {
                    console.log("Permission to change storage persistence was denied");
                }
            });
        }
    }

    /**
     * Generate a UUID
     */
    uuid() {
        return uuidv4();
    }

    /** A new cursor namespace rewalks legacy coverage without clearing docs or pending edits. */
    async selectSyncProtocol(stable: boolean, list: Ref<SyncListEntry[]>, cancelled = () => false) {
        const key = stable ? `${this.legacySyncListKey}:timestamp-id-v1` : this.legacySyncListKey;
        const generation = this.syncGeneration;
        const select = this.cursorSelection.then(async () => {
            if (cancelled() || generation !== this.syncGeneration || key === this.syncListKey)
                return;
            const stored = await this.getLuminaryInternals(key);
            const { validSyncProgress } = await import("../api/sync/cursor");
            if (cancelled() || generation !== this.syncGeneration) return;
            this.syncListKey = key;
            list.value = validSyncProgress(stored) ? stored : [];
        });
        this.cursorSelection = select.catch(() => undefined);
        await select;
    }

    async getSyncList(syncListRef?: Ref<SyncListEntry[]>) {
        const _v = await this.getLuminaryInternals(this.syncListKey);
        if (_v && Array.isArray(_v)) {
            if (syncListRef) {
                syncListRef.value = _v;
            } else {
                const { syncList } = await import("../api/sync/state");
                syncList.value = _v;
            }
        }
        return _v;
    }

    async setSyncList(syncListRef?: Ref<SyncListEntry[]>) {
        const list = syncListRef
            ? syncListRef.value
            : (await import("../api/sync/state")).syncList.value;
        // Clone the raw array: cloning through the reactive proxy is several times slower.
        return await this.setLuminaryInternals(this.syncListKey, cloneDeep(toRaw(list)));
    }

    async setLuminaryInternals(key: string, value: any) {
        return await this.luminaryInternals.put({ id: key, value: value }, key);
    }

    async getLuminaryInternals(key: string): Promise<any> {
        // Let read failures reject the caller's startup/sync operation instead of
        // leaving an outer promise pending after an async executor throws.
        const row = (await this.luminaryInternals.get(key)) as LuminaryInternals | undefined;
        return row?.value;
    }

    /**
     * Get an IndexedDB document by its id
     */
    get<T extends BaseDocumentDto>(id: Uuid) {
        return this.docs.get(id) as unknown as Promise<T>;
    }

    /** Replayed sync pages must not overwrite queued local edits or reappear after a clear. */
    async applySyncPage(docs: BaseDocumentDto[], cancelled = () => false) {
        await this.transaction("rw", this.docs, this.localChanges, async () => {
            if (cancelled()) return;
            const ids = docs.map((doc) =>
                doc.type === DocType.DeleteCmd ? (doc as DeleteCmdDto).docId : doc._id,
            );
            const queued = new Set(await this.localChanges.where("docId").anyOf(ids).keys());
            await this.bulkPut(docs.filter((_doc, i) => !queued.has(ids[i])));
        });
    }

    /** Bulk insert documents and apply commands that delete documents. */
    bulkPut(docs: BaseDocumentDto[]) {
        // Idempotent, so safe to retry whole after a transient WebKit IndexedDB abort.
        return retryOnTransientIndexedDbError(() => this.bulkPutOnce(docs));
    }

    // Must stay idempotent: `bulkPut` may run it twice after a transient IndexedDB error.
    private async bulkPutOnce(docs: BaseDocumentDto[]) {
        const candidateDeleteCmds = docs.filter(
            (doc) =>
                doc.type === DocType.DeleteCmd && this.validateDeleteCommand(doc as DeleteCmdDto),
        ) as DeleteCmdDto[];

        // Bulk-fetch target docs once, then skip any deleteCmd whose target is already
        // at-or-newer than the deleteCmd itself (e.g. unpublish-then-republish race).
        const targetIds = candidateDeleteCmds.map((cmd) => cmd.docId);
        const existing = targetIds.length > 0 ? await this.docs.bulkGet(targetIds) : [];
        const existingById = new Map<string, BaseDocumentDto>();
        for (const d of existing) {
            if (d) existingById.set(d._id, d);
        }

        const applicableCmds = candidateDeleteCmds.filter(
            (cmd) => !isDeleteCmdSuperseded(cmd, existingById.get(cmd.docId)),
        );
        const toDeleteIds = applicableCmds.map((cmd) => cmd.docId);

        if (toDeleteIds.length > 0) {
            await this.docs.bulkDelete(toDeleteIds);

            // Reported straight after the delete: a retry after a later failure finds these docs
            // gone and would not report them again.
            const deleted = new Map<Uuid, DocDeletedByCommand>();
            for (const cmd of applicableCmds) {
                const stored = existingById.get(cmd.docId) as Partial<ContentDto> | undefined;
                if (!stored || deleted.has(cmd.docId)) continue;
                deleted.set(cmd.docId, {
                    docId: cmd.docId,
                    docType: stored.type ?? cmd.docType,
                    deleteReason: cmd.deleteReason,
                    ...(stored.parentId !== undefined && { parentId: stored.parentId }),
                    ...(stored.parentType !== undefined && { parentType: stored.parentType }),
                    ...(stored.language !== undefined && { language: stored.language }),
                    ...(cmd.newMemberOf !== undefined && { newMemberOf: [...cmd.newMemberOf] }),
                });
            }
            if (deleted.size > 0) notifyDocsDeletedByCommand(Array.from(deleted.values()));
        }

        const nonDeleteDocs = docs.filter((doc) => doc.type !== DocType.DeleteCmd);

        // Content is the only doctype whose `fts` index is used locally (offline trigram search
        // via the `*fts` MultiEntry index). Other doctypes (e.g. User/Redirect) may carry a
        // server-only `fts` used only by the `/fts` endpoint; strip it before persisting so it
        // can't pollute the offline Content index (stray matches + df/IDF skew) or bloat Dexie.
        const cleanedDocs = nonDeleteDocs.map((doc) => {
            if (doc.type === DocType.Content) return doc;
            const d = doc as Record<string, any>;
            if (d.fts === undefined && d.ftsTokenCount === undefined) return doc;
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const { fts, ftsTokenCount, ...rest } = d;
            return rest as BaseDocumentDto;
        });

        // Skip docs identical to the stored copy: rewriting one changes nothing, yet it re-indexes
        // the doc and re-runs every live query whose range covers it. Clients other than the CMS
        // never keep expired docs (see deleteExpired), so an expired doc is not written either;
        // a stored copy of it is removed instead.
        const now = Date.now();
        const { changed, expiredIds } = await this.transaction("rw", this.docs, async () => {
            const stored = await this.docs.bulkGet(cleanedDocs.map((doc) => doc._id));
            const changed: BaseDocumentDto[] = [];
            const expiredIds: Uuid[] = [];
            cleanedDocs.forEach((doc, i) => {
                const expiryDate = (doc as { expiryDate?: number }).expiryDate;
                if (!config.cms && typeof expiryDate === "number" && expiryDate <= now) {
                    if (stored[i]) expiredIds.push(doc._id);
                } else if (!isSameDoc(stored[i], doc)) {
                    changed.push(doc);
                }
            });
            if (expiredIds.length > 0) await this.docs.bulkDelete(expiredIds);
            if (changed.length > 0) await this.docs.bulkPut(changed);
            return { changed, expiredIds };
        });

        if (
            toDeleteIds.length > 0 ||
            expiredIds.length > 0 ||
            changed.some((doc) => doc.type === DocType.Content)
        ) {
            scheduleCorpusStatsRecompute();
        }
    }

    /**
     * Return true if there are some documents of the specified DocType
     */
    async someByType(docType: DocType) {
        return (await this.docs.where("type").equals(docType).first()) != undefined;
    }

    /**
     * Get IndexedDB documents by their parentId(s)
     * @param parentId - The parentId(s) to filter by
     * @param parentType - Optional: The parent type to filter by
     */
    whereParent(
        parentId: Uuid | Uuid[],
        parentType?: DocType.Post | DocType.Tag,
        languageId?: Uuid,
    ) {
        let res;
        if (Array.isArray(parentId)) {
            res = this.docs.where("parentId").anyOf(parentId);
        } else {
            res = this.docs.where({ parentId });
        }

        if (parentType) res = res.and((d) => d.parentType == parentType);

        if (languageId) res = res.and((d) => d.language == languageId);

        return res.toArray() as unknown as Promise<ContentDto[]>;
    }

    /**
     * Check if a tag document is of a certain tag type
     */
    async isTagType(id: Uuid, tagType: TagType) {
        const doc = await this.get<TagDto>(id);
        if (!doc) return false;
        return doc.type === DocType.Tag && doc.tagType === tagType;
    }

    /**
     * Get all tags of a certain tag type
     */
    async tagsWhereTagType(tagType: TagType, options?: QueryOptions): Promise<TagDto[]> {
        if (!options?.languageId) {
            console.error("Language ID is required");
            return [];
        }
        if (options.sortOptions) {
            console.error("Sort options are not applicable to tag type queries");
            return [];
        }

        // Get all tags of the specified tag type
        const res = (await this.docs
            .where({ type: DocType.Tag, tagType })

            // Optionally only include pinned or unpinned tags
            .and((t) => {
                if (options?.filterOptions?.pinned === true) return t.pinned === 1;
                if (options?.filterOptions?.pinned === false) return t.pinned === 0;
                return true;
            })
            .toArray()) as TagDto[];

        // Filter array in memory
        let filtered = res;
        const now = Date.now();
        filtered = await filterAsync(res, async (tag: TagDto) => {
            // Get the content document of the tag for the selected language
            const tagContent = await this.whereParent(tag._id, DocType.Tag, options.languageId);

            // Check if the tag has content in the selected language
            if (tagContent.length == 0) return false;

            // Exclude results which are not publised
            if (tagContent[0].status == PublishStatus.Draft) return false;

            // Exlcude results where the publish date is in the future
            if (!tagContent[0].publishDate || tagContent[0].publishDate > now) return false;

            // Exclude results where the expiry date is in the past
            if (tagContent[0].expiryDate && tagContent[0].expiryDate < now) return false;

            // Optionally only include tags that are not tagged with other tags of the same tag type
            if (options?.filterOptions?.topLevelOnly) {
                return !(await someAsync(tag.tags, async (tagId) =>
                    this.isTagType(tagId, tagType),
                ));
            }

            return true;
        });

        // Get the newest content publish date per tag
        const newestContent: { tagId: Uuid; publishDate: number }[] = [];
        const pList = [];
        for (const tag of filtered) {
            pList.push(
                this.contentWhereTag(tag._id, {
                    languageId: options.languageId,
                    filterOptions: { limit: 1, docType: options.filterOptions?.docType },
                    sortOptions: { sortBy: "publishDate", sortOrder: "desc" },
                }).then((content) => {
                    if (content.length > 0) {
                        newestContent.push({
                            tagId: tag._id,
                            publishDate: content[0].publishDate!,
                        });
                    }
                }),
            );
        }
        await Promise.all(pList);

        // Filter out tags that are not used
        const usedTags = filtered.filter((tag) => newestContent.some((c) => c.tagId == tag._id));

        // Sort the decending tags by the newest content publish date
        const sorted = usedTags.sort((a, b) => {
            const aDate = newestContent.find((c) => c.tagId == a._id)?.publishDate || 0;
            const bDate = newestContent.find((c) => c.tagId == b._id)?.publishDate || 0;
            return bDate - aDate;
        });

        // Optionally limit the number of results.
        if (options?.filterOptions?.limit) {
            return sorted.slice(0, options.filterOptions.limit);
        }

        return sorted;
    }

    /**
     * Get all content documents that are tagged with the passed tag ID. If no tagId is passed, return all posts and tags.
     */
    async contentWhereTag(tagId?: Uuid, options?: QueryOptions) {
        if (options?.filterOptions?.topLevelOnly) {
            console.error("Top level only filter is not applicable to content queries");
            return [];
        }
        if (!options?.languageId) {
            console.error("Language ID is required");
            return [];
        }
        if (!tagId && !options.filterOptions?.limit) {
            console.error("Limit is required if no tagId is passed");
            return [];
        }

        let res;
        if (options.filterOptions?.limit) {
            res = this.docs.orderBy("publishDate");
        } else {
            res = this.docs.where("type").equals(DocType.Content);
        }

        res.and((d) => {
            const doc = d as ContentDto;
            // Check type
            if (doc.type != DocType.Content) return false;

            // Optionally filter by parent DocType
            if (options.filterOptions?.docType && doc.parentType != options.filterOptions.docType) {
                return false;
            }

            // Filter by language
            if (doc.language != options.languageId) return false;

            // Filter by status
            if (doc.status != "published") return false;

            // Filter by publish date
            if (doc.publishDate == undefined || doc.publishDate > Date.now()) return false;

            // Filter by expiry date
            if (doc.expiryDate != undefined && doc.expiryDate < Date.now()) return false;

            // Optionally filter by tagId
            if (!doc.parentTags || (tagId && !doc.parentTags.some((tag) => tag == tagId)))
                return false;

            return true;
        });

        // Optionally limit the number of results
        if (options.filterOptions?.limit) res = res.limit(options.filterOptions.limit);

        // Optionally sort the results (in memory sorting)
        if (options.sortOptions?.sortBy) {
            let sorted = res;
            if (options.sortOptions.sortOrder == "desc") sorted = res.reverse();

            return (await sorted.sortBy(options.sortOptions.sortBy)) as unknown as Promise<
                ContentDto[]
            >;
        }

        return (await res.toArray()) as unknown as Promise<ContentDto[]>;
    }

    /**
     * Update or insert a document into the database and queue the change to be sent to the API. If the deleteReq flag is set, the document will be deleted from the local database and the document with deleteReq flag will be queued to be sent to the API.
     * @param options {UpsertOptions} - The options to upsert a document
     * @returns the queued `localChanges` entry's id — pass it to {@link waitForLocalChangeAck} to await the real server ack instead of assuming success.
     */
    async upsert<T extends BaseDocumentDto>(
        options: UpsertOptions<T>,
    ): Promise<{ localChangeId: number }> {
        if (this.isDefaultInstance) return this.upsertAndQueue(options);
        // Source pulls check the queue and write docs in the same transaction. Keep a
        // local edit and its queue entry atomic too, so neither side can miss the other.
        return this.transaction("rw", this.docs, this.localChanges, () =>
            this.upsertAndQueue(options),
        );
    }

    private async upsertAndQueue<T extends BaseDocumentDto>(
        options: UpsertOptions<T>,
    ): Promise<{ localChangeId: number }> {
        // Unwrap the (possibly) reactive object — toRaw is shallow, so cloneDeep is required
        // to strip nested reactive Proxies before IndexedDB's structured clone algorithm runs.
        const raw = cloneDeep(toRaw(options.doc));

        if (!options.localChangesOnly) {
            // The server's copy of this change is skipped when it syncs back, being identical, so
            // the search stats are marked here.
            let contentChanged = raw.type === DocType.Content;
            if (options.doc.deleteReq) {
                // Delete the document from the local database. The document will be deleted from the API when the change is sent from the localChanges table
                await this.docs.delete(raw._id);
                options.overwriteLocalChanges = true;

                // If the document is a post or tag, delete all the associated content documents
                // Note: We do not need to send delete requests to the API, as the API will delete the content documents when the parent document is deleted
                if (raw.type == DocType.Post || raw.type == DocType.Tag) {
                    const children = await this.docs.where("parentId").equals(raw._id).delete();
                    if (children > 0) contentChanged = true;
                }
            } else {
                await this.docs.put(raw, raw._id);
            }
            if (contentChanged) scheduleCorpusStatsRecompute();
        }

        if (options.overwriteLocalChanges) {
            // Delete the previous change from the localChanges table (if any). It will never
            // get a real server ack now (superseded by the new queued change below), so resolve
            // any caller awaiting THAT entry's ack via waitForLocalChangeAck first — otherwise
            // it would hang forever.
            const superseded = await this.localChanges.where({ docId: raw._id }).toArray();
            await this.localChanges.where({ docId: raw._id }).delete();
            for (const change of superseded) {
                if (change.id == null) continue;
                this.settleLocalChangeAck(change.id, {
                    ack: AckStatus.Accepted,
                    message: "Superseded by a newer local change",
                });
            }
        }

        // Queue the change to be sent to the API
        const localChangeId = await this.localChanges.put({
            doc: raw,
            docId: raw._id,
        });
        // Usually this creates the pending entry. If an unusually fast ack was already
        // parked by settleLocalChangeAck, preserve that settled entry instead of replacing it.
        this.getOrCreateLocalChangeAck(localChangeId);
        return { localChangeId };
    }

    /**
     * Resolve once the real outcome of a queued local change (identified by the
     * `localChangeId` `upsert` returned) is known: either the actual server ack, via
     * {@link applyLocalChangeAck} once connectivity allows it to upload, or a synthetic
     * `Accepted` if a later edit to the same doc supersedes it first (see `upsert`'s
     * `overwriteLocalChanges` handling). Stays pending indefinitely while offline — the
     * change is durably queued and will resolve once the app reconnects.
     */
    waitForLocalChangeAck(localChangeId: number): Promise<ChangeReqAckDto> {
        return this.getOrCreateLocalChangeAck(localChangeId).promise;
    }

    /**
     * End a UI wait when the current upload attempt cannot produce a server ack. The queued
     * change is intentionally left in IndexedDB and will be retried after reconnect/mutation.
     */
    failLocalChangeAck(localChangeId: number, message: string) {
        this.settleLocalChangeAck(
            localChangeId,
            {
                ack: AckStatus.Rejected,
                message,
            },
            true,
        );
    }

    /**
     * Convert a numeric (UNIX) date to a DateTime object
     */
    toDateTime(date: number) {
        return DateTime.fromMillis(date).setLocale(navigator.language || "en-US");
    }

    /**
     * Convert a numeric (UNIX) date to an ISO date string
     * @param date
     * @returns
     */
    toIsoDateTime(date: number) {
        return DateTime.fromMillis(date)
            .setLocale(navigator.language || "en-US")
            .toISO({
                includeOffset: false,
                suppressSeconds: true,
            });
    }

    /**
     * Convert a DateTime object to a numeric (UNIX) date
     */
    fromDateTime(date: DateTime) {
        return date.setLocale(navigator.language || "en-US").toMillis();
    }

    /**
     * Convert an ISO date string to a numeric (UNIX) date
     * @param date
     * @returns
     */
    fromIsoDateTime(date: string) {
        return DateTime.fromISO(date)
            .setLocale(navigator.language || "en-US")
            .toMillis();
    }

    /**
     * Get all local changes
     */
    getLocalChanges() {
        return this.localChanges.toArray() as unknown as Promise<LocalChangeDto[]>;
    }

    /**
     * Apply a change request ack from the API
     * @param ack The acknowledgement from the API
     * @param localChange The local change that was sent (used to identify which entry to delete)
     */
    async applyLocalChangeAck(ack: ChangeReqAckDto, localChange: LocalChangeDto) {
        if (this.isDefaultInstance) return this.applyQueuedLocalChangeAck(ack, localChange);
        await this.transaction("rw", this.docs, this.localChanges, async () => {
            // A cleared or superseded source edit must not restore a previous owner's doc.
            if (!(await this.localChanges.get(localChange.id))) return;
            await this.applyQueuedLocalChangeAck(ack, localChange);
        });
    }

    private async applyQueuedLocalChangeAck(ack: ChangeReqAckDto, localChange: LocalChangeDto) {
        if (ack.ack == "rejected") {
            // CouchDB's own tombstone reason for a write against an already-deleted doc —
            // i.e. another client deleted this doc before our change synced. The cleanup
            // below (deleting the local copy) already reconciles state correctly, so this
            // isn't an actionable error for the user.
            if (!this.quietAcks && ack.message !== "deleted") {
                changeReqErrors.value.push(ack.message || "Unknown error occured");
            }
            if (ack.docs && Array.isArray(ack.docs)) {
                // Replace our local copy(s) with the provided database version
                await this.docs.bulkPut(ack.docs);
                if (ack.docs.some((doc) => doc.type === DocType.Content)) {
                    scheduleCorpusStatsRecompute();
                }
            } else if (!this.quietAcks) {
                // Otherwise attempt to delete the item, as it might have been a rejected create action
                await this.docs.delete(localChange.doc._id);
                if (localChange.doc.type === DocType.Content) scheduleCorpusStatsRecompute();
            }
        }

        if (!this.quietAcks && ack.ack == "accepted" && ack.warnings && ack.warnings.length > 0) {
            changeReqWarnings.value = ack.warnings;
        }

        if (!this.quietAcks && ack.ack == "accepted" && ack.info && ack.info.length > 0) {
            changeReqInfo.value = ack.info;
        }

        await this.localChanges.delete(localChange.id);

        this.settleLocalChangeAck(localChange.id, ack);
    }

    /**
     * Return a list of documents and change documents of specified DocType that are NOT members of the given groupIds as a Dexie collection
     */
    private whereNotMemberOfAsCollection(
        groupIds: Array<Uuid>,
        docType: DocType,
        // changeDocs = false,
    ) {
        // Query groups and group changeDocs
        if (docType === DocType.Group) {
            return this.docs.where({ type: docType }).filter((group) => {
                // Check if the ACL field exists
                if (!group.acl) return false;

                // The AclMap already indicates if the user has view access to the group, so we only need to check that the group document is not listed in the AclMap
                return !groupIds.includes(group._id);
            });
        }

        // Query other documents
        let query: Collection<BaseDocumentDto, IndexableType>;

        if (docType == DocType.Post || docType == DocType.Tag) {
            query = this.docs.where("type").equals(docType).or("parentType").equals(docType);
        } else {
            query = this.docs.where("type").equals(docType);
        }

        return query.filter((doc) => {
            // Check if the memberOf field exists
            if (!doc.memberOf) return false;

            // Check if the document is NOT a member of the given groupIds
            return !doc.memberOf.some((groupId) => groupIds.includes(groupId));
        });
    }

    /**
     * Delete documents to which access has been revoked
     * @param options - changeDocs: If true, deletes change documents instead of regular documents
     */
    deleteRevoked(): Promise<void> {
        // CMS visibility is gated by CmsView, the app's by View (GitHub #160). Choose explicitly
        // from the consumer mode — no hidden substitution.
        const groupsPerDocType = getAccessibleGroups(
            config.cms ? AclPermission.CmsView : AclPermission.View,
        );

        const evictions = Object.values(DocType)
            .filter((t) => t !== DocType.Content) // Exclude content documents as they are deleted together with their parent's document type
            .map(async (docType) => {
                let groups = groupsPerDocType[docType as DocType];
                if (groups === undefined) groups = [];

                const revokedDocs = this.whereNotMemberOfAsCollection(groups, docType as DocType);

                // Only Content feeds the search stats, so only Content deletes are counted.
                let contentDeleted = 0;

                // Delete associated Language content documents
                if (docType === DocType.Language) {
                    const revokedLanguages = await revokedDocs.toArray();
                    const revokedlanguageIds = revokedLanguages.map((l) => l._id);
                    contentDeleted += await this.docs
                        .where("language")
                        .anyOf(revokedlanguageIds)
                        .delete();
                }

                const revokedIds = (await revokedDocs.primaryKeys()) as string[];

                if (revokedIds.length > 0) {
                    // A post's or tag's content goes with it (see whereNotMemberOfAsCollection).
                    if (docType === DocType.Post || docType === DocType.Tag) {
                        contentDeleted += await this.whereNotMemberOfAsCollection(groups, docType)
                            .filter((doc) => doc.type === DocType.Content)
                            .count();
                    }
                    await this.whereNotMemberOfAsCollection(groups, docType as DocType).delete();
                }
                return contentDeleted;
            });

        // Keep `syncList` consistent with the docs just evicted. A column must never claim coverage
        // of a group the user can no longer access: an `eof` column left standing after its docs are
        // gone suppresses the re-walk on a later re-grant (the memberOf is unchanged, so the
        // new-groups growth path never triggers), leaving only the ~1000ms head-tolerance re-fetch —
        // the "one post / one tag" partial-sync bug (#160). This is the symmetric half of the doc
        // eviction above and generalises the one-time Group-only `resetGroupSyncListForRecovery`.
        const reconciled = this.reconcileSyncListToAccess(groupsPerDocType);

        return Promise.all([Promise.allSettled(evictions), reconciled]).then(([results]) => {
            // The stats only go out of date when the access change removed Content. An eviction
            // that failed may have removed some before it did, so it counts as a change too.
            const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
            const contentDeleted = results.some((r) => r.status === "fulfilled" && r.value > 0);
            if (contentDeleted || failed) scheduleCorpusStatsRecompute();
            if (failed) throw failed.reason;
        });
    }

    /**
     * Trim every `syncList` column to the groups the user can still access, dropping columns whose
     * groups were all revoked. Mirrors {@link deleteRevoked}'s doc eviction so the sync cursor and
     * the stored docs stay in lockstep. A column's permission doc type is `subType ?? type`: Content
     * (`content:post`) and DeleteCmd (`deleteCmd:post`) inherit their parent Post/Tag groups, exactly
     * as the eviction does via the `parentType` match.
     *
     * Delegates the per-column work to the canonical {@link trim} primitive (the documented
     * "user left groups" path), once per distinct chunkType, passing only `memberOf` so language and
     * publishDate coverage is left intact. After a partial revoke a column shrinks to its surviving
     * groups; a later re-grant of the dropped group then arrives as a genuine memberOf growth (a
     * fresh column walked to depth, then merged) — the incremental path, not a reset.
     */
    private async reconcileSyncListToAccess(groupsPerDocType: Record<DocType, Uuid[]>) {
        const [{ syncList }, { trim }, { splitChunkTypeString }] = await Promise.all([
            import("../api/sync/state"),
            import("../api/sync/trim"),
            import("../api/sync/utils"),
        ]);

        // Snapshot the distinct chunkTypes before trim() mutates the list in place.
        const chunkTypes = Array.from(new Set(syncList.value.map((e) => e.chunkType)));
        for (const chunkType of chunkTypes) {
            const { type, subType } = splitChunkTypeString(chunkType);
            const permissionType = subType ?? type;
            if (isUserActivityType(permissionType)) continue;
            trim({ type, subType, memberOf: groupsPerDocType[permissionType] ?? [] });
        }

        await this.setSyncList();
    }

    /**
     * Delete expired documents from the database for non-cms clients
     * @returns
     */
    async deleteExpired() {
        if (config.cms) {
            return;
        }

        const expiredIds = (await this.docs
            .where("expiryDate")
            .belowOrEqual(DateTime.now().toMillis())
            .primaryKeys()) as string[];

        if (expiredIds.length > 0) {
            await this.docs.bulkDelete(expiredIds);
            scheduleCorpusStatsRecompute();
        }
    }

    /**
     * Validates a delete command and returns true if the document referred to in the delete command should be deleted.
     * `SlugChange` deliberately falls through to `false`: the content is still live under
     * a new slug, so clients must not evict it — only the SSG build acts on the cmd's slug.
     */
    validateDeleteCommand(cmd: DeleteCmdDto) {
        if (cmd.deleteReason == DeleteReason.Deleted) {
            return true;
        }

        if (cmd.deleteReason == DeleteReason.StatusChange) {
            // Only delete the document if the client is not a CMS client
            if (!config.cms) return true;
        }

        if (
            cmd.deleteReason == DeleteReason.PermissionChange &&
            // Only delete the document if the client does not have access to the updated MemberOf
            // group, evaluated against the consumer's visibility gate: CmsView for the CMS, View
            // for the app (GitHub #160).
            cmd.newMemberOf &&
            !verifyAccess(
                cmd.newMemberOf,
                cmd.docType,
                config.cms ? AclPermission.CmsView : AclPermission.View,
                "any",
            )
        ) {
            return true;
        }

        return false;
    }

    /** Clear source tables without changing the default sync cursor or response cache. */
    async clear() {
        this.syncGeneration++;
        await this.transaction(
            "rw",
            [this.docs, this.localChanges, this.luminaryInternals, this.retention],
            () =>
                Promise.all([
                    this.docs.clear(),
                    this.localChanges.clear(),
                    this.luminaryInternals.clear(),
                    this.retention.clear(),
                ]),
        );
    }

    /** Purge the default content cache, leaving its legacy activity side table alone. */
    async purge() {
        if (!this.isDefaultInstance) {
            throw new Error("purge() is only supported on the default database instance");
        }
        this.syncGeneration++;

        for (const entry of Array.from(this.localChangeAcks.values())) {
            if (!entry.settled) {
                entry.settled = true;
                entry.resolve({
                    ack: AckStatus.Rejected,
                    message: "Local database was purged before the change could be uploaded",
                });
            }
        }
        this.localChangeAcks.clear();

        const { syncList } = await import("../api/sync/state");
        syncList.value = [];
        // Also drop the HybridQuery response-cache windows (localStorage) so a later mount can't
        // seed a stale first-paint window from the now-purged dataset.
        const { clearResponseCache } = await import("../util/HybridQuery/responseCache");
        clearResponseCache();
        reconciledAccessMap = undefined;
        await Promise.all([
            this.docs.clear(),
            this.localChanges.clear(),
            this.luminaryInternals.clear(),
            // Drop offline-retention stamps too — their docs are being cleared, so leaving the rows
            // would orphan them.
            this.retention.clear(),
        ]);
    }
}

export let db: Database;

const attachVersionChangeReloadHandler = (database: Database) => {
    // Dexie's own `versionchange` default closes this connection so the other tab's upgrade
    // can proceed, and it has to: holding on would block that tab for as long as this one
    // lives. Subscribers run before the default, so this adds to it rather than replacing it.
    //
    // Closing is enough for a hidden tab, which reopens on next use. A visible one is running
    // code built for the old schema, so it reloads onto the new version instead of carrying
    // on against a database it can no longer use. Reloading only the visible tab keeps this
    // to the page someone is actually looking at.
    database.on("versionchange", () => {
        if (typeof document === "undefined" || typeof window === "undefined") return;
        if (document.visibilityState !== "visible") return;
        window.location.reload();
    });
};

const blockedDatabases = new Set<Database>();

/** Register upgrade handlers before opening either the default or a source database. */
async function openDatabaseConnection(database: Database): Promise<void> {
    database.on("blocked", () => {
        blockedDatabases.add(database);
        dbUpgradeBlocked.value = true;
    });
    attachVersionChangeReloadHandler(database);
    try {
        if (!database.isOpen()) await database.open();
    } finally {
        blockedDatabases.delete(database);
        dbUpgradeBlocked.value = blockedDatabases.size > 0;
    }
}

/**
 * Opens the existing database for use in a Web Worker, where {@link initDatabase} cannot run
 * (it reads the schema version from localStorage). The schema is taken from the database as it
 * is; only the tables are exposed, so a worker task that reaches for a `Database` method still
 * fails — worker tasks are meant to be reads.
 */
export async function openDatabaseInWorker(): Promise<void> {
    // Opening a missing database would create an empty one ahead of the app's own schema.
    if (!(await Dexie.exists(DEFAULT_DB_NAME)))
        throw new Error(`${DEFAULT_DB_NAME} does not exist yet`);
    const connection = new Dexie(DEFAULT_DB_NAME);
    await connection.open();
    db = {
        name: connection.name,
        docs: connection.table("docs"),
        localChanges: connection.table("localChanges"),
        luminaryInternals: connection.table("luminaryInternals"),
        retention: connection.table("retention"),
    } as unknown as Database;
}

/**
 * Raised when another tab holds an older version of the database open and this one is
 * waiting to upgrade. The wait resolves on its own once that tab closes its connection,
 * so this is a state to surface, not an error — the app binds a notification to it.
 */
export const dbUpgradeBlocked = ref(false);

let deleteExpiredTimer: ReturnType<typeof setInterval> | undefined;

export async function initDatabase() {
    const _v: number = await getDbVersion(DEFAULT_DB_NAME);
    db = new Database(_v, config.docsIndex, {
        name: DEFAULT_DB_NAME,
        indexStorageKey: `${DEFAULT_DB_INDEX_KEY}:${DEFAULT_DB_NAME}`,
        syncListKey: DEFAULT_SYNC_LIST_KEY,
        requestPersistentStorage: true,
        includeUserActivityTable: true,
    });

    // Awaiting open() rather than the "ready" event means a rejected open is raised as a
    // boot error instead of leaving this promise unsettled. A blocked open is not rejected:
    // it stays pending until the blocking connection closes, which is what we want.
    await openDatabaseConnection(db);

    // Rescan the FTS corpus stats on startup only when they are missing or out of date (see
    // corpusStatsNeedRecompute): the scan reads every doc's index, and the stats from the last
    // run are kept in the database.
    // Uses setTimeout(0) to avoid Dexie PSD zone deadlocks during initialization.
    setTimeout(() => {
        void corpusStatsNeedRecompute()
            .catch(() => true)
            .then((needed) => needed && scheduleCorpusStatsRecompute());
    }, 0);

    // Wait a little to give the app time to load before deleting expired content to help speed up the initial app loading time
    setTimeout(() => {
        db.deleteExpired();
    }, 5000);

    // Expiry passing produces no doc change, so nothing is pushed or re-synced — without
    // this, the startup sweep above is the only eviction a long-lived session ever gets and
    // an expired doc lingers (still passing the read filter's page-load `sessionNow` bound)
    // until a restart. Indexed `expiryDate` seek, so each pass is cheap.
    // Offline ticks are skipped so an offline reader isn't stripped of content mid-session.
    // Cleared first so re-running initDatabase() doesn't stack sweeps.
    clearInterval(deleteExpiredTimer);
    deleteExpiredTimer = setInterval(() => {
        if (!isConnected.value) return;
        db.deleteExpired();
    }, getDeleteExpiredIntervalMs());

    // Listen for changes to the access map and delete documents that the user no longer has access to.
    // No `{ immediate: true }`: at init the persisted accessMap may be empty (not-loaded) or stale,
    // and purging against it can over-delete. The server-authoritative map arrives via the socket
    // `clientConfig` event shortly after init and triggers this watcher with real data.
    reconciledAccessMap = await db.getLuminaryInternals(RECONCILED_ACCESS_MAP_KEY);
    watchValue(accessMap, (value) => {
        // An empty accessMap means "not loaded yet" (the useLocalStorage default), NOT "no access".
        // Purging on it would match every group with an `acl` field (and every doc with a
        // `memberOf`) and delete them all before the server's clientConfig socket event populates
        // the real map. Logout cleanup goes through purge(), not here.
        if (Object.keys(value).length === 0) return;

        // deleteRevoked scans every doc, so skip it when the map is the one it last completed
        // against: nothing can have been revoked since. The check stays synchronous because
        // deleteRevoked reads the map as it starts.
        const signature = JSON.stringify(toRaw(value));
        if (signature === reconciledAccessMap) return;
        reconciledAccessMap = undefined;
        void db.luminaryInternals.delete(RECONCILED_ACCESS_MAP_KEY);
        void db.deleteRevoked().then(() => {
            if (JSON.stringify(toRaw(accessMap.value)) !== signature) return;
            reconciledAccessMap = signature;
            return db.setLuminaryInternals(RECONCILED_ACCESS_MAP_KEY, signature);
        });
    });

    // Watch syncList for changes and persist to IndexedDB
    import("../api/sync/state").then(({ syncList }) => {
        watch(
            syncList,
            () => {
                db.setSyncList(syncList);
            },
            { deep: true },
        );
    });
}

/**
 * Open a non-singleton database instance. Used by source-specific stores.
 */
export async function openDatabase(options: OpenDatabaseOptions): Promise<Database> {
    const _v: number = await getDbVersion(options.name);
    const instance = new Database(_v, options.docsIndex ?? config.docsIndex, {
        name: options.name,
        indexStorageKey: options.indexStorageKey,
        syncListKey: options.syncListKey,
        requestPersistentStorage: options.requestPersistentStorage,
        includeUserActivityTable: options.includeUserActivityTable,
        quietAcks: options.quietAcks,
    });

    await openDatabaseConnection(instance);

    return instance;
}

/**
 * Get IndexDB version before DB class is initialized. Rejects on error rather than only
 * logging, because this runs before the app is mounted and a promise that never settles
 * here strands the user on the boot screen with nothing reported.
 * @returns IndexDB Version
 */
export const getDbVersion = (databaseName: string = DEFAULT_DB_NAME) =>
    new Promise<number>((resolve, reject) => {
        const request = indexedDB.open(databaseName);

        request.onsuccess = (event: any) => {
            const db = event.target.result;
            const version: number = (db && db.version) || 0;
            db.addEventListener("close", () => {});
            db.close();
            dbUpgradeBlocked.value = false;
            resolve(version);
        };
        // Not an error: another connection holds an older version open. The request stays
        // pending and fires `onsuccess` once that connection closes.
        request.onblocked = () => {
            dbUpgradeBlocked.value = true;
        };
        request.onerror = () => {
            reject(new Error("Database error while reading the database version"));
        };
    });

/**
 * Concatenate Shared Library index with the external index, to avoid having duplicate indexes
 * @param index1 - Shared Library Index
 * @param index2 - External Index
 * @returns
 */
const concatIndex = (index1: string, index2: string) => {
    const i1: string[] = index1.replace(/\s/g, "").split(",");
    const i2: string[] = index2.replace(/\s/g, "").split(",");
    const s = new Set([...i1, ...i2]);

    return Array.from(s)
        .filter((val) => val != "")
        .toString();
};

/**
 * Compare current DB index with new DB index to determine if the DB version should be updated
 * @param dbVersion - Current DB version
 * @param oldIndex - Current DB docs index
 * @param newIndex - New DB docs index
 * @returns
 */
const bumpDBVersion = (
    dbVersion: number,
    oldIndex: string,
    newIndex: dbIndex,
    indexStorageKey: string,
) => {
    if (oldIndex.trim() == JSON.stringify(newIndex).trim()) return dbVersion;
    localStorage.setItem(indexStorageKey, JSON.stringify(newIndex));
    console.log(`dbVersion updated from ${dbVersion} to ${dbVersion + 1}`);
    return dbVersion + 1;
};

// suppress DatabaseClosedError - this is not an error, but just a message that says the database has been closed
// but the message comes through as a error, that is why it needs to be suppressed
//
// Guarded because this runs at import time and importing this library does not imply a
// browser. Vite loads a config file in bare Node, so the SSG config's `luminary-shared`
// import reached this line and threw before any config could be read. Without a DOM there
// is no rejection event to suppress anyway.
if (typeof window !== "undefined") {
    window.addEventListener("unhandledrejection", (ev) => {
        if (ev.reason.name === "DatabaseClosedError") {
            ev.preventDefault();
        }
    });
}
