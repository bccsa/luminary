import { DbService, FtsContentDocValue } from "../db/db.service";
import { ContentDto } from "../dto/ContentDto";
import { DeleteReason, DocType, PublishStatus, Uuid } from "../enums";

/** What search filters and strict-sorts on for one Content document. */
export type FtsContentDetails = {
    /** Revision number (`_rev` prefix), so an older copy never replaces a newer one. */
    rev: number;
    parentType: DocType;
    status: PublishStatus;
    publishDate: number | null;
    expiryDate: number | null;
    language: Uuid;
    memberOf: Uuid[];
    parentTags: Uuid[];
    updatedTimeUtc: number | null;
    title: string | null;
    author: string | null;
};

/** {@link FtsContentDetails} from a row of the `fts-content-index` docs view. */
export function detailsFromIndex(v: FtsContentDocValue): FtsContentDetails {
    const [
        rev,
        parentType,
        status,
        publishDate,
        expiryDate,
        language,
        memberOf,
        parentTags,
        updatedTimeUtc,
        title,
        author,
    ] = v;
    return {
        rev: rev || 0,
        parentType,
        status,
        publishDate,
        expiryDate,
        language,
        memberOf,
        parentTags,
        updatedTimeUtc,
        title,
        author,
    };
}

/**
 * {@link FtsContentDetails} for a document, exactly as the `fts-content-index` docs view emits
 * them (the spec runs both on the same documents).
 */
export function detailsFromDoc(doc: ContentDto): FtsContentDetails {
    const d = doc as Record<string, any>;
    // Through JSON like a view value, so a missing field reads null here as it does from the index.
    const value: FtsContentDocValue = JSON.parse(
        JSON.stringify([
            parseInt(d._rev, 10),
            d.parentType,
            d.status,
            d.publishDate || null,
            d.expiryDate || null,
            d.language,
            d.memberOf,
            d.parentTags || [],
            d.updatedTimeUtc || null,
            d.title || null,
            d.author || null,
        ]),
    );
    return detailsFromIndex(value);
}

/**
 * The search details of every indexed Content document, so the trigram index rows can hold just
 * a weight. Loaded from the index's docs view, kept current from the change feed, and reloaded
 * after the feed drops.
 */
export class FtsContentCache {
    private readonly entries = new Map<Uuid, FtsContentDetails>();
    private loading: Promise<void> | undefined;
    /** Bumped when the feed drops, so a load still in flight cannot refill the cleared cache. */
    private generation = 0;

    constructor(private readonly db: DbService) {
        db.on("update", (doc: any) => {
            if (doc?.type === DocType.Content) {
                if (doc.fts) this.store(doc);
                else this.entries.delete(doc._id);
            }
            // A content DeleteCmd carries its parent's type as docType, so match on the id alone.
            else if (doc?.type === DocType.DeleteCmd && doc.deleteReason === DeleteReason.Deleted)
                this.entries.delete(doc.docId);
        });
        const reset = () => {
            this.generation++;
            this.entries.clear();
            this.loading = undefined;
        };
        db.on("disconnect", reset);
        db.on("reconnect", reset);
    }

    /** Details for each of `docIds` the index has, reading any not held yet from the index. */
    async getMany(docIds: Uuid[]): Promise<Map<Uuid, FtsContentDetails>> {
        await this.load();
        const missing = docIds.filter((id) => !this.entries.has(id));
        if (missing.length > 0) {
            for (const [id, v] of await this.db.ftsContentDocs(missing))
                this.keep(id, detailsFromIndex(v));
        }
        const found = new Map<Uuid, FtsContentDetails>();
        for (const id of docIds) {
            const details = this.entries.get(id);
            if (details) found.set(id, details);
        }
        return found;
    }

    /** Details of `doc`, or of the newer revision of it already held. */
    store(doc: ContentDto): FtsContentDetails {
        return this.keep(doc._id, detailsFromDoc(doc));
    }

    get size(): number {
        return this.entries.size;
    }

    private keep(docId: Uuid, details: FtsContentDetails): FtsContentDetails {
        const existing = this.entries.get(docId);
        if (existing && existing.rev >= details.rev) return existing;
        this.entries.set(docId, details);
        return details;
    }

    private load(): Promise<void> {
        if (this.loading) return this.loading;
        const generation = this.generation;
        const loading = this.db
            .ftsContentDocs()
            .then((all) => {
                if (generation !== this.generation) return;
                for (const [id, v] of all) this.keep(id, detailsFromIndex(v));
            })
            .catch((err) => {
                if (this.loading === loading) this.loading = undefined;
                throw err;
            });
        this.loading = loading;
        return loading;
    }
}
