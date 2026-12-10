import {
    computed,
    nextTick,
    ref,
    toRaw,
    watch,
    type ComputedRef,
    type Ref,
    type WritableComputedRef,
} from "vue";
import {
    db,
    DocType,
    AckStatus,
    type ContentDto,
    type ContentParentDto,
    type MediaDto,
    type PostDto,
    type PostType,
    type TagDto,
    type TagType,
    type Uuid,
    useHybridQuery,
    useHybridQueryWithState,
    toEditable,
    queryLocal,
} from "luminary-shared";
import * as _ from "lodash";

export type UseEditContentSourceOptions = {
    /** The route `id` param as a getter (reactive). `"new"` starts a fresh draft. */
    id: () => string;
    docType: DocType.Post | DocType.Tag;
    tagOrPostType: TagType | PostType;
    /** Called when an existing parent id resolves to nothing in the database. */
    onParentNotFound: () => void;
};

export type UseEditContentSource = {
    /** The id currently being edited. Updated on route change and by {@link installClones}. */
    currentId: Ref<Uuid>;
    /** True when the initial route param was `"new"`. */
    newDocument: boolean;
    /** Editable parent doc (single-doc adapter over the toEditable array). */
    editableParent: WritableComputedRef<ContentParentDto>;
    /** Editable content children. */
    editableContent: Ref<ContentDto[]>;
    /** Clean DB baseline for the parent (read-only diff source). */
    existingParent: Ref<ContentParentDto | undefined>;
    /** Clean DB baseline for the content children (read-only diff source). */
    existingContent: Ref<ContentDto[] | undefined>;
    /** True when the parent or any content child has unsaved user edits. */
    isDirty: Ref<boolean>;
    /** True when the parent itself has unsaved user edits (excludes content children). */
    isParentDirty: Ref<boolean>;
    /** Per-content-item dirty check, keyed by content `_id`. */
    isContentItemDirty: ComputedRef<(id: Uuid) => boolean>;
    /**
     * True when the parent or any content child has a change saved locally and queued for
     * upload but not yet acknowledged by the server (pending offline change).
     */
    hasLocalChanges: Ref<boolean>;
    /**
     * True when someone else changed the parent or a content child on the server while the user
     * holds unsaved edits (a genuine concurrent-edit conflict). Backed by toEditable's `isModified`.
     */
    hasIncomingChanges: Ref<boolean>;
    /** Per-doc incoming-change check (parent or content), keyed by `_id`. */
    isIncomingChange: ComputedRef<(id: Uuid) => boolean>;
    /** True while an existing doc has not yet hydrated (drives the loading state). */
    isLoading: Ref<boolean>;
    /**
     * Persist the parent + edited content children and re-baseline the dirty state.
     * `preferredLanguage`: the translation being edited, used as the linked-dates source.
     */
    save: (preferredLanguage?: Uuid) => Promise<void>;
    /**
     * Persist `media` onto the parent as last saved, and nothing else: the editor's other
     * unsaved edits stay unsaved, and the new media reads as saved. Settles with the
     * server's answer, so it waits while offline; rejects when the server refuses it.
     */
    saveMedia: (media: Pick<MediaDto, "hlsUrl" | "hlsKey">) => Promise<void>;
    /** Whether anything other than `fields` is unsaved, on the parent or any translation. */
    hasEditsBesides: (fields: (keyof ContentParentDto)[]) => boolean;
    /** Delete the parent document (does not mark content children for deletion). */
    deleteParent: (deleteMediaFiles?: boolean) => Promise<boolean>;
    /** Revert the parent and all content children to their last-saved state. */
    revert: () => void;
    /**
     * Install duplicated (unsaved) clones as the current editable doc + children and
     * point the live queries at the new id. The clones live in `editable` but not in
     * `shadow`, so the new id's empty live source can't wipe them.
     */
    installClones: (clonedParent: ContentParentDto, clonedContent: ContentDto[]) => void;
};

// Optional booleans: UI writes `false`, DB often omits the field — treat as equal for dirty checks.
function normaliseParent(item: ContentParentDto): ContentParentDto {
    const copy = { ...item };
    if (copy.showComingSoon === false) delete copy.showComingSoon;
    if (copy.useVerticalTileLayout === false) delete copy.useVerticalTileLayout;
    if (copy.alwaysOffline === false) delete copy.alwaysOffline;
    if (copy.authorType === "person") delete copy.authorType; // "person" = default — DB often omits the field
    return copy;
}

/**
 * Give translations without a publish date the dates of a dated sibling (preferring the
 * translation being edited), as the API's linkDates cascade would. Each translation is a
 * separate change request, so one sent without a publish date is otherwise rejected before
 * the cascade from its sibling can reach it.
 */
function fillLinkedDates(children: ContentDto[], preferredLanguage?: Uuid) {
    const dated = children.filter((c) => !c.deleteReq && c.publishDate != null);
    const source = dated.find((c) => c.language === preferredLanguage) ?? dated[0];
    if (!source) return;
    for (const c of children) {
        if (c.deleteReq || c.publishDate != null) continue;
        // Both dates, so a translation's own expiry can't land before the borrowed publish date
        c.publishDate = source.publishDate;
        c.expiryDate = source.expiryDate;
    }
}

/**
 * Owns the data layer of the content editor: local-first reactive loading (parent and
 * content children via {@link useHybridQuery}), editable copies with dirty tracking via
 * {@link toEditable}, and the persistence + revert + duplicate primitives. UI concerns
 * (permissions, notifications, routing, language selection) stay with the caller.
 *
 * Must be called synchronously in a component `setup` so the live subscriptions tear
 * down on unmount.
 */
/** How often a change still queued after a lost connection is looked at again. */
export const QUEUED_CHANGE_POLL_MS = 1000;

export function useEditContentSource(options: UseEditContentSourceOptions): UseEditContentSource {
    const { docType, tagOrPostType, onParentNotFound } = options;

    // `currentId` is the reactive key the sources track — updated on route change and
    // on duplicate(). A "new" route generates an id up front.
    const initialId = options.id();
    const newDocument = initialId === "new";
    const currentId = ref<Uuid>(initialId === "new" ? db.uuid() : initialId);

    // Live sources — both via HybridQuery (Dexie-first + live socket). HybridQuery
    // supplements content older than the local sync window from the API;
    // parentId / [type+_id] indexes keep Dexie reads off a full table scan.
    // `docHasLocalChange` is a global queryable over the outgoing-change queue (it reflects every
    // queued doc, not just this query's window), so one accessor from the parent bundle covers
    // the parent and all content children.
    const { output: liveParent, hasLocalChanges: docHasLocalChange } =
        useHybridQueryWithState<ContentParentDto>(
            () => ({ selector: { type: docType, _id: currentId.value }, $limit: 1 }),
            { live: true, persistOffline: true },
        );
    const liveContent = useHybridQuery<ContentDto>(
        () => ({
            selector: { type: DocType.Content, parentId: currentId.value },
            $sort: [{ publishDate: "desc" }],
            use_index: "content-parentId-publishDate-index",
        }),
        { live: true, persistOffline: true },
    );

    // toEditable sources. Hydrated eagerly by `load()` (`db.get` + `queryLocal`) and then
    // kept fresh by the HybridQuery watchers — but LATCHED: a transient or late empty
    // emission (re-subscription on an id change, a reconnect) never wipes already-loaded
    // data and the in-progress edits toEditable derives from it. `load()` resets + reloads
    // them when the id changes.
    const parentSource = ref<ContentParentDto[]>([]);
    const contentSource = ref<ContentDto[]>([]);
    watch(
        liveParent,
        () => {
            if (liveParent.value.length) parentSource.value = liveParent.value;
        },
        { immediate: true },
    );
    watch(
        liveContent,
        () => {
            if (liveContent.value.length) contentSource.value = liveContent.value;
        },
        { immediate: true },
    );

    // Editable copies that diff against their source. `toEditable` tracks user vs.
    // source edits so an external change doesn't clobber in-progress work; a doc present
    // in `editable` but not in `shadow` (new / just-duplicated, never saved) is never
    // removed when the source is empty — this is what protects unsaved docs.
    //
    // `imageData`/`media` are back-patched: after an upload completes the server clears
    // `uploadData` and populates `fileCollections`, then re-emits the parent. toEditable
    // keeps these two fields tracking the source even while the user edits other fields, so
    // the processed result is not lost (server-wins for these fields).
    const parentEditable = toEditable<ContentParentDto>(parentSource, {
        persistOffline: true,
        backPatchFields: ["imageData", "media"],
        filterFn: normaliseParent,
    });
    const { remove: removeParent } = parentEditable;
    const contentEditable = toEditable<ContentDto>(contentSource, {
        persistOffline: true,
        // Server-owned fields, re-stamped on every parent save. Without back-patching,
        // this editor's own save comes back as "changed remotely by someone else".
        backPatchFields: [
            "memberOf",
            "parentTags",
            "parentType",
            "parentImageData",
            "parentImageBucketId",
            "parentMedia",
            "parentMediaBucketId",
            "parentPostType",
            "parentTagType",
            "parentPinned",
            "parentTaggedDocs",
            "parentPublishDateVisible",
            "parentShowComingSoon",
            "parentAlwaysOffline",
            "parentUseVerticalTileLayout",
            "parentAuthorType",
            "parentLinkDates",
            "availableTranslations",
            "fts",
            "ftsTokenCount",
            "wordCount",
            "previousSlugs",
            "statusChangeDeleteCmdId",
        ],
        // Optional fields: the UI writes "" / undefined where the DB simply omits the key. Strip
        // every empty own-key so typing-then-clearing any optional field reads clean again — both
        // sides are filtered before the dirty compare, so this is symmetric and needs no per-field
        // list to keep in sync with ContentDto. `0`/`false` are left intact (strict checks), and
        // required fields (title/slug) are never empty at save time.
        filterFn: (item) => {
            const copy = { ...item };
            for (const key of Object.keys(copy) as (keyof ContentDto)[]) {
                if (copy[key] === "" || copy[key] === undefined)
                    delete (copy as Record<string, unknown>)[key];
            }
            return copy;
        },
    });
    const { remove: removeContent, save: saveContent } = contentEditable;
    const editableContent = contentEditable.editable;

    // Single-doc adapter: callers bind a single doc, but toEditable works on arrays.
    // Proxy slot 0 — the getter returns the live element (so in-place mutations
    // propagate), the setter handles whole-object reassigns.
    const editableParent = computed<ContentParentDto>({
        get: () => parentEditable.editable.value[0],
        set: (val) => {
            const arr = parentEditable.editable.value;
            if (arr.length === 0) arr.push(val);
            else arr.splice(0, 1, val);
        },
    });

    // "existing" baselines for read-only diff, derived from the clean source.
    const existingParent = computed<ContentParentDto | undefined>(() => parentSource.value[0]);
    const existingContent = computed<ContentDto[] | undefined>(() => contentSource.value);

    const isLoading = computed(() => editableParent.value == undefined);

    // New-document draft: seed a template parent into `editable` (NOT `shadow`) so it
    // reads as dirty and survives the empty source. Existing docs are deliberately NOT
    // seeded — they stay unrendered until `load()` hydrates the real doc, so a premature
    // save can never persist an empty placeholder.
    const seedTemplate = (id: Uuid) => {
        const template: ContentParentDto = {
            _id: id,
            type: docType,
            updatedTimeUtc: 0,
            memberOf: [],
            tags: [],
            publishDateVisible: true,
            linkDates: true,
        };
        if (docType === DocType.Tag) {
            (template as TagDto).tagType = tagOrPostType as TagType;
            (template as TagDto).pinned = 0;
            (template as TagDto).publishDateVisible = false;
        } else {
            (template as PostDto).postType = tagOrPostType as PostType;
            (template as PostDto).publishDateVisible = true;
        }
        parentEditable.editable.value.splice(0, parentEditable.editable.value.length, template);
    };

    // Eagerly hydrate an existing doc's sources via a prompt one-shot read (not bound to
    // liveQuery scheduling latency), so real data is present before the user can act.
    const load = (id: Uuid) => {
        db.get<ContentParentDto>(id).then((doc) => {
            if (currentId.value !== id) return; // a newer navigation superseded this load
            if (!doc) {
                onParentNotFound();
                return;
            }
            parentSource.value = [doc];
            // Hydrate the editable directly (don't wait for toEditable's watcher hop) so
            // real data is present in one tick — unless the user already edited during
            // the load window.
            if (!parentEditable.isEdited.value(doc._id)) {
                parentEditable.editable.value.splice(
                    0,
                    parentEditable.editable.value.length,
                    _.cloneDeep(doc),
                );
                parentEditable.updateShadow(doc._id);
            }
        });
        queryLocal<ContentDto>({ selector: { type: DocType.Content, parentId: id } }).then(
            (docs) => {
                if (currentId.value === id && docs.length) contentSource.value = docs;
            },
        );
    };

    if (newDocument) seedTemplate(currentId.value);
    else load(currentId.value);

    watch(options.id, (newId) => {
        if (newId === "new") {
            currentId.value = db.uuid();
            parentSource.value = [];
            contentSource.value = [];
            seedTemplate(currentId.value);
        } else if (newId !== currentId.value) {
            currentId.value = newId;
            parentSource.value = [];
            contentSource.value = [];
            load(newId);
        }
    });

    const isDirty = computed(() => {
        if (editableParent.value && parentEditable.isEdited.value(editableParent.value._id))
            return true;
        return editableContent.value.some((c) => contentEditable.isEdited.value(c._id));
    });

    // Parent-only dirty signal for EditContentParent's settings banner.
    const isParentDirty = computed(
        () => !!editableParent.value && parentEditable.isEdited.value(editableParent.value._id),
    );

    // Per-content-item dirty signal for EditContentValidation's per-translation badge,
    // keyed by content _id (rendered once per translation in a v-for).
    const isContentItemDirty = computed(() => (id: Uuid) => contentEditable.isEdited.value(id));

    // Pending offline changes: the parent or any content child has a change queued in
    // localChanges (saved locally, not yet acked by the server).
    const hasLocalChanges = computed(() => {
        if (editableParent.value && docHasLocalChange.value(editableParent.value._id)) return true;
        return editableContent.value.some((c) => docHasLocalChange.value(c._id));
    });

    // Concurrent-edit conflict: the server value diverged from our baseline while we hold unsaved
    // edits. toEditable's `isModified` is true only in that case (an unedited doc's incoming change
    // flows in silently), so this is exactly "someone else pushed a change to what I'm editing".
    // The server-owned fields a save round-trip rewrites are back-patched above, so they
    // never reach this comparison — without that, every save came back as someone else's edit.
    const isIncomingChange = computed(
        () => (id: Uuid) =>
            parentEditable.isModified.value(id) || contentEditable.isModified.value(id),
    );
    const hasIncomingChanges = computed(() => {
        const p = editableParent.value;
        if (p && parentEditable.isModified.value(p._id)) return true;
        return editableContent.value.some((c) => contentEditable.isModified.value(c._id));
    });

    const hasEditsBesides = (fields: (keyof ContentParentDto)[]) => {
        const parent = editableParent.value;
        const saved = existingParent.value;
        if (!parent || !saved) return true;
        const comparable = (doc: ContentParentDto) => ({
            ..._.omit(normaliseParent(toRaw(doc)), fields),
            _rev: "",
            updatedTimeUtc: 0,
            updatedBy: "",
        });
        if (!_.isEqual(comparable(parent), comparable(saved))) return true;
        return editableContent.value.some((c) => contentEditable.isEdited.value(c._id));
    };

    const save = async (preferredLanguage?: Uuid) => {
        const parent = editableParent.value;
        if (!parent) return;

        // The parent is always persisted on save (even when unedited): this is the editor's
        // established contract, so it is written directly rather than via parentEditable.save()
        // (which would no-op an unedited parent).
        const saveParent = async () => {
            await db.upsert({ doc: parent });
            parentEditable.updateShadow(parent._id);
        };

        const children = [...editableContent.value];
        if (parent.linkDates) {
            fillLinkedDates(children, preferredLanguage);
            await nextTick(); // let toEditable's dirty tracking see the filled dates
        }
        const saveChildren = () =>
            Promise.all(
                children.map((c) => (c.deleteReq ? removeContent(c._id) : saveContent(c._id))),
            );

        // Saving a parent makes the server re-save its content from the stored copies, so
        // content queued after it would come back briefly with the text from before this save.
        // A parent the server doesn't have yet (no `_rev`) goes first: its content needs it.
        if (parent._rev) {
            await saveChildren();
            await saveParent();
        } else {
            await saveParent();
            await saveChildren();
        }
    };

    /**
     * The server's answer to a queued change. A connection lost before it answered also
     * reads as rejected, but leaves the change queued to be sent again; only once it has
     * left the queue is the answer the server's own.
     */
    const serverAnswer = async (localChangeId: number) => {
        for (;;) {
            const ack = await db.waitForLocalChangeAck(localChangeId);
            if (ack.ack !== AckStatus.Rejected) return ack;
            if (!(await db.localChanges.get(localChangeId))) {
                // The queue entry goes just before its answer is recorded: read it again.
                return db.waitForLocalChangeAck(localChangeId);
            }
            await new Promise((resolve) => setTimeout(resolve, QUEUED_CHANGE_POLL_MS));
        }
    };

    const saveMedia = async (media: Pick<MediaDto, "hlsUrl" | "hlsKey">) => {
        const saved = existingParent.value;
        if (!saved) throw new Error("The document has not been saved yet.");

        const doc = _.cloneDeep(toRaw(saved));
        doc.media = { ...doc.media, ...media };
        const { localChangeId } = await db.upsert({ doc });
        // Set rather than left to the live query, so the editor sees it at once: `media` is
        // back-patched, which moves it into the editable copy and its baseline together.
        parentSource.value = [doc];

        const ack = await serverAnswer(localChangeId);
        if (ack.ack !== AckStatus.Rejected) return;
        // A refusal without the server's copy deletes the local one, which the live query
        // does not pass on: put back what was saved, so the refused media does not read
        // as saved.
        if (!ack.docs?.length) parentSource.value = [saved];
        throw new Error(ack.message || "The server refused the change.");
    };

    /**
     * Delete the parent and, when asked, the media files in storage with it.
     *
     * The flag is set on the document rather than passed alongside it because a
     * delete is a change request: the whole document goes to the API with
     * `deleteReq` set, and `media.deleteFiles` is a write-only field the API reads
     * and never stores. Nothing to undo afterwards — the document is gone either
     * way, and the field never reaches the database.
     */
    const deleteParent = async (deleteMediaFiles = false): Promise<boolean> => {
        const parent = editableParent.value;
        if (!parent) return false;
        if (deleteMediaFiles && parent.media) parent.media.deleteFiles = true;
        const res = await removeParent(parent._id);
        return res?.ack === AckStatus.Accepted;
    };

    const revert = () => {
        const pid = editableParent.value?._id;
        if (pid && existingParent.value) parentEditable.revert(pid);
        // Snapshot the ids first — revert() splices new (unsaved) rows out of the array.
        for (const id of editableContent.value.map((c) => c._id)) {
            contentEditable.revert(id);
        }
    };

    const installClones = (clonedParent: ContentParentDto, clonedContent: ContentDto[]) => {
        // The clones are unsaved, so they have no source baseline: clear the sources and
        // install the clones as in-editable-not-in-shadow docs (which the live queries
        // for the new id — emitting empty — can't wipe). Point the queries at the new id.
        parentSource.value = [];
        contentSource.value = [];
        editableParent.value = clonedParent;
        editableContent.value = clonedContent;
        currentId.value = clonedParent._id;
    };

    return {
        currentId,
        newDocument,
        editableParent,
        editableContent,
        existingParent,
        existingContent,
        isDirty,
        isParentDirty,
        isContentItemDirty,
        hasLocalChanges,
        hasIncomingChanges,
        isIncomingChange,
        isLoading,
        save,
        saveMedia,
        hasEditsBesides,
        deleteParent,
        revert,
        installClones,
    };
}
