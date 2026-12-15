import { EventEmitter } from "events";
import { DbService } from "../db/db.service";
import { DeleteReason, DocType } from "../enums";
import { FtsScoringCache } from "./ftsScoringCache";

function content(id: string, rev: string, title: string, ftsTokenCount = 10): any {
    return { _id: id, _rev: rev, type: DocType.Content, title, ftsTokenCount };
}

function makeCache(maxDocs?: number) {
    const db = new EventEmitter();
    const cache = new FtsScoringCache(db as unknown as DbService, maxDocs);
    return { db, cache };
}

describe("FtsScoringCache", () => {
    it("stores the length and the prepared word-match text", () => {
        const { cache } = makeCache();
        cache.store(content("d1", "1-a", "Garden Party", 42));
        const entry = cache.get("d1");
        expect(entry.tokenCount).toBe(42);
        expect(entry.text[0]).toBe(" garden party ");
    });

    it("never replaces a newer revision with an older one", () => {
        const { cache } = makeCache();
        cache.store(content("d1", "3-c", "new"));
        expect(cache.store(content("d1", "2-b", "old")).text[0]).toBe(" new ");
        expect(cache.get("d1").text[0]).toBe(" new ");
    });

    it("takes newer revisions from the change feed, including for docs not yet cached", () => {
        const { db, cache } = makeCache();
        cache.store(content("d1", "1-a", "old"));
        db.emit("update", content("d1", "2-b", "new"));
        db.emit("update", content("d2", "5-e", "fresh"));
        expect(cache.get("d1").text[0]).toBe(" new ");
        // A fetch that started before the edit must not bring the old text back.
        cache.store(content("d2", "4-d", "stale"));
        expect(cache.get("d2").text[0]).toBe(" fresh ");
    });

    it("ignores other document types", () => {
        const { db, cache } = makeCache();
        db.emit("update", { _id: "p1", _rev: "1-a", type: DocType.Post, title: "x" });
        expect(cache.size).toBe(0);
    });

    it("drops a deleted document (its DeleteCmd carries the parent's type)", () => {
        const { db, cache } = makeCache();
        cache.store(content("d1", "1-a", "x"));
        db.emit("update", {
            _id: "cmd1",
            type: DocType.DeleteCmd,
            docId: "d1",
            docType: DocType.Post,
            deleteReason: DeleteReason.Deleted,
        });
        expect(cache.get("d1")).toBeUndefined();
    });

    it("keeps a document on a status or permission DeleteCmd (it still exists)", () => {
        const { db, cache } = makeCache();
        cache.store(content("d1", "1-a", "x"));
        db.emit("update", {
            _id: "cmd1",
            type: DocType.DeleteCmd,
            docId: "d1",
            docType: DocType.Post,
            deleteReason: DeleteReason.StatusChange,
        });
        expect(cache.get("d1")).toBeDefined();
    });

    it.each(["disconnect", "reconnect"])("clears on %s", (event) => {
        const { db, cache } = makeCache();
        cache.store(content("d1", "1-a", "x"));
        db.emit(event);
        expect(cache.size).toBe(0);
    });

    it("drops the least recently used document past the limit", () => {
        const { cache } = makeCache(2);
        cache.store(content("d1", "1-a", "x"));
        cache.store(content("d2", "1-a", "x"));
        cache.get("d1"); // d2 is now the least recently used
        cache.store(content("d3", "1-a", "x"));
        expect(cache.get("d2")).toBeUndefined();
        expect(cache.get("d1")).toBeDefined();
        expect(cache.get("d3")).toBeDefined();
    });
});
