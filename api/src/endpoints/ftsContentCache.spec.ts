import * as fs from "fs";
import * as path from "path";
import { FtsContentCache, detailsFromDoc, detailsFromIndex } from "./ftsContentCache";
import { DeleteReason, DocType, PublishStatus } from "../enums";

/** Run a design doc's map function on `doc` the way CouchDB does: JSON in, JSON-serialised rows out. */
function runMap(file: string, view: string, doc: object): Array<{ key: any; value: any }> {
    const ddoc = JSON.parse(
        fs.readFileSync(path.join(__dirname, "../db/designDocs", file), "utf8"),
    );
    const rows: Array<{ key: any; value: any }> = [];
    const emit = (key: unknown, value: unknown) =>
        rows.push(JSON.parse(JSON.stringify({ key, value })));
    const map = new Function("emit", `return (${ddoc.views[view].map});`)(emit);
    map(JSON.parse(JSON.stringify(doc)));
    return rows;
}

const DOCS = [
    {
        _id: "full",
        _rev: "3-abc",
        type: "content",
        parentType: "post",
        status: "published",
        publishDate: 1700,
        expiryDate: 1800,
        language: "lang-eng",
        memberOf: ["g1", "g2"],
        parentTags: ["t1"],
        updatedTimeUtc: 1750,
        title: "Garden",
        author: "Ann",
        fts: ["gar:2.5", "ard:1", "a:b:3"],
    },
    {
        // Zero, empty and missing values that the index turns into null or [].
        _id: "sparse",
        _rev: "1-def",
        type: "content",
        parentType: "tag",
        status: "draft",
        publishDate: 0,
        title: "",
        updatedTimeUtc: 0,
        fts: ["den:0.5"],
    },
    { _id: "no-fts", _rev: "1-x", type: "content", parentType: "post", status: "published" },
    { _id: "post", _rev: "1-x", type: "post", fts: ["gar:1"] },
];

describe("fts-content-index", () => {
    it.each(DOCS.map((d) => [d._id, d]))(
        "holds the same rows and details as fts-trigram-index (%s)",
        (_id, doc) => {
            const old = runMap("fts-trigram-index.json", "fts-trigram-index", doc);
            const trigrams = runMap("fts-content-index.json", "trigrams", doc);
            const docs = runMap("fts-content-index.json", "docs", doc);

            expect(trigrams).toHaveLength(old.length);
            trigrams.forEach((row, i) => {
                expect(row.key).toEqual([old[i].key, old[i].value[5]]);
                expect(row.value).toBe(old[i].value[0]);
            });
            if (old.length > 0) {
                expect(docs).toHaveLength(1);
                expect(docs[0].value.slice(1)).toEqual(old[0].value.slice(1));
            }
        },
    );

    it.each(DOCS.filter((d) => d.type === "content" && d.fts).map((d) => [d._id, d]))(
        "gives the cache the details the docs view emits (%s)",
        (_id, doc) => {
            const [row] = runMap("fts-content-index.json", "docs", doc);
            expect(detailsFromDoc(doc as any)).toEqual(detailsFromIndex(row.value));
        },
    );
});

describe("FtsContentCache", () => {
    let db: { on: jest.Mock; ftsContentDocs: jest.Mock };
    let cache: FtsContentCache;
    const emit = (event: string, payload?: unknown) =>
        db.on.mock.calls.filter(([e]) => e === event).forEach(([, fn]) => fn(payload));

    const indexValue = (rev: number, status = PublishStatus.Published) =>
        [rev, DocType.Post, status, 1000, null, "lang-eng", ["g1"], [], 1000, "T", null] as any;
    const contentDoc = (id: string, rev: number, status: PublishStatus) => ({
        _id: id,
        _rev: `${rev}-x`,
        type: DocType.Content,
        parentType: DocType.Post,
        status,
        publishDate: 1000,
        language: "lang-eng",
        memberOf: ["g1"],
        fts: ["gar:1"],
    });

    beforeEach(() => {
        db = {
            on: jest.fn(),
            ftsContentDocs: jest.fn(async (ids?: string[]) =>
                ids ? new Map() : new Map([["a", indexValue(2)]]),
            ),
        };
        cache = new FtsContentCache(db as any);
    });

    it("loads every document's details from the index once", async () => {
        await cache.getMany(["a"]);
        const found = await cache.getMany(["a"]);

        expect(found.get("a").status).toBe(PublishStatus.Published);
        expect(db.ftsContentDocs).toHaveBeenCalledTimes(1);
        expect(db.ftsContentDocs).toHaveBeenCalledWith();
    });

    it("reads details it does not hold from the index, and leaves out ids the index lacks", async () => {
        db.ftsContentDocs.mockImplementation(async (ids?: string[]) =>
            ids ? new Map([["b", indexValue(1)]]) : new Map([["a", indexValue(2)]]),
        );

        const found = await cache.getMany(["a", "b", "gone"]);

        expect([...found.keys()]).toEqual(["a", "b"]);
        expect(db.ftsContentDocs).toHaveBeenLastCalledWith(["b", "gone"]);
    });

    it("takes a newer revision from the change feed and ignores an older one", async () => {
        await cache.getMany([]);

        emit("update", contentDoc("a", 3, PublishStatus.Draft));
        expect((await cache.getMany(["a"])).get("a").status).toBe(PublishStatus.Draft);

        emit("update", contentDoc("a", 1, PublishStatus.Published));
        expect((await cache.getMany(["a"])).get("a").status).toBe(PublishStatus.Draft);
    });

    it("forgets a deleted document and one no longer indexed", async () => {
        await cache.getMany([]);
        emit("update", contentDoc("b", 1, PublishStatus.Published));

        emit("update", {
            type: DocType.DeleteCmd,
            deleteReason: DeleteReason.Deleted,
            docId: "a",
        });
        emit("update", { ...contentDoc("b", 2, PublishStatus.Published), fts: undefined });

        expect(cache.size).toBe(0);
    });

    it("starts over after the change feed drops", async () => {
        await cache.getMany([]);
        emit("disconnect");
        expect(cache.size).toBe(0);

        await cache.getMany(["a"]);
        expect(db.ftsContentDocs).toHaveBeenCalledTimes(2);
        expect(cache.size).toBe(1);
    });

    it("discards a load still running when the change feed drops", async () => {
        let finish: (v: Map<string, any>) => void;
        db.ftsContentDocs.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));

        const pending = cache.getMany([]);
        emit("reconnect");
        finish(new Map([["a", indexValue(1)]]));
        await pending;

        expect(cache.size).toBe(0);
    });

    it("retries a load that failed", async () => {
        db.ftsContentDocs.mockRejectedValueOnce(new Error("couch down"));

        await expect(cache.getMany(["a"])).rejects.toThrow("couch down");
        expect((await cache.getMany(["a"])).has("a")).toBe(true);
    });
});
