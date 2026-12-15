import { DbService } from "../db/db.service";
import { ContentDto } from "../dto/ContentDto";
import { DeleteReason, DocType } from "../enums";
import { wordMatchText } from "../util/ftsScoring";

/** Most documents kept (about 4 KB of text each); the least recently used are dropped first. */
export const FTS_SCORING_CACHE_MAX_DOCS = 5000;

/** What search scoring needs from a Content document. */
export type FtsScoringEntry = {
    /** Revision number (`_rev` prefix), so an older copy never replaces a newer one. */
    rev: number;
    tokenCount: number;
    /** See {@link wordMatchText}. */
    text: Array<string | null>;
};

/**
 * Per-document scoring data for server-side search, so a search fetches only the documents it
 * returns rather than every document it scores, and normalises each document's text once rather
 * than on every search. Kept current from the change feed; cleared when the feed drops.
 */
export class FtsScoringCache {
    private readonly entries = new Map<string, FtsScoringEntry>();

    constructor(
        db: DbService,
        private readonly maxDocs = FTS_SCORING_CACHE_MAX_DOCS,
    ) {
        db.on("update", (doc: any) => {
            if (doc?.type === DocType.Content) this.store(doc);
            // A content DeleteCmd carries its parent's type as docType, so match on the id alone.
            else if (doc?.type === DocType.DeleteCmd && doc.deleteReason === DeleteReason.Deleted)
                this.delete(doc.docId);
        });
        db.on("disconnect", () => this.entries.clear());
        db.on("reconnect", () => this.entries.clear());
    }

    get(docId: string): FtsScoringEntry | undefined {
        const entry = this.entries.get(docId);
        if (entry) {
            // Re-insert so Map order tracks recency for eviction.
            this.entries.delete(docId);
            this.entries.set(docId, entry);
        }
        return entry;
    }

    /** Scoring data for `doc`, or for the newer revision of it already cached. */
    store(doc: ContentDto): FtsScoringEntry {
        const rev = parseInt(doc._rev, 10) || 0;
        const existing = this.entries.get(doc._id);
        if (existing && existing.rev >= rev) return existing;

        const entry = { rev, tokenCount: doc.ftsTokenCount, text: wordMatchText(doc) };
        this.entries.delete(doc._id);
        this.entries.set(doc._id, entry);
        if (this.entries.size > this.maxDocs) this.entries.delete(this.entries.keys().next().value);
        return entry;
    }

    delete(docId: string): void {
        this.entries.delete(docId);
    }

    get size(): number {
        return this.entries.size;
    }
}
