import * as fs from "fs";
import * as path from "path";
import {
    findIdInList,
    findParentIdInList,
    MAX_ID_FANOUT,
    MAX_PARENT_FANOUT,
    parentFanoutOrder,
    runIdListFanout,
    runParentIdFanout,
} from "./queryIdFanout";

describe("findIdInList", () => {
    it("finds a single-key `_id: { $in: [strings] }` clause and dedupes", () => {
        const and = [{ type: "content" }, { _id: { $in: ["a", "b", "a"] } }] as any;
        expect(findIdInList(and)).toEqual({ clause: and[1], ids: ["a", "b"] });
    });

    it("ignores an `_id` clause that carries other keys", () => {
        expect(findIdInList([{ _id: { $in: ["a"] }, type: "content" }] as any)).toBeUndefined();
    });

    it("ignores a list with another operator beside `$in`, which a split would drop", () => {
        expect(findIdInList([{ _id: { $in: ["a", "b"], $ne: "a" } }] as any)).toBeUndefined();
        expect(
            findParentIdInList([{ parentId: { $in: ["p1", "p2"], $nin: ["p1"] } }] as any),
        ).toBeUndefined();
    });

    it("ignores non-string ids, empty lists, and equality", () => {
        expect(findIdInList([{ _id: { $in: [] } }] as any)).toBeUndefined();
        expect(findIdInList([{ _id: { $in: [1, 2] } }] as any)).toBeUndefined();
        expect(findIdInList([{ _id: { $eq: "a" } }] as any)).toBeUndefined();
        expect(findIdInList(undefined)).toBeUndefined();
    });
});

describe("runIdListFanout", () => {
    const query = (extra: any = {}) => ({
        selector: { $and: [{ type: "content" }, { _id: { $in: ["a", "b"] } }] },
        ...extra,
    });

    it("issues one equality query per id and merges, summing execution stats", async () => {
        const q = query();
        const hit = findIdInList(q.selector.$and)!;
        const execFind = jest.fn(async (sub: any) => {
            const id = sub.selector.$and.find((c: any) => c._id?.$eq)._id.$eq;
            return {
                docs: [{ _id: id, updatedTimeUtc: id === "a" ? 10 : 20 }],
                execution_stats: { total_docs_examined: 1 },
            };
        });

        const res = await runIdListFanout(q as any, hit, execFind);

        expect(execFind).toHaveBeenCalledTimes(2);
        expect(res.docs.map((d: any) => d._id).sort()).toEqual(["a", "b"]);
        expect(res.execution_stats?.total_docs_examined).toBe(2);
        expect(res.blockStart).toBe(20);
        expect(res.blockEnd).toBe(10);
    });

    it("applies the original sort + limit to the merged result", async () => {
        const q = query({ sort: [{ updatedTimeUtc: "desc" }], limit: 1 });
        const hit = findIdInList(q.selector.$and)!;
        const execFind = jest.fn(async (sub: any) => {
            const id = sub.selector.$and.find((c: any) => c._id?.$eq)._id.$eq;
            return { docs: [{ _id: id, updatedTimeUtc: id === "a" ? 10 : 20 }] };
        });

        const res = await runIdListFanout(q as any, hit, execFind);

        expect(res.docs).toEqual([{ _id: "b", updatedTimeUtc: 20 }]);
    });

    it("pins the [type, _id] index on each sub-query, replacing the original's", async () => {
        const q = query({ use_index: "some-index" });
        const hit = findIdInList(q.selector.$and)!;
        const execFind = jest.fn((sub: any) => Promise.resolve({ docs: [], _echo: sub }));

        await runIdListFanout(q as any, hit, execFind);

        for (const call of execFind.mock.calls) {
            expect((call[0] as any).use_index).toBe("type-id-index");
        }
    });

    it("pins an index the design docs define on `type` then `_id`", () => {
        const ddoc = JSON.parse(
            fs.readFileSync(path.join(__dirname, "../db/designDocs/type-id-index.json"), "utf8"),
        );
        expect(ddoc._id).toBe("_design/type-id-index");
        expect(ddoc.views["type-id-index"].options.def.fields).toEqual(["type", "_id"]);
    });
});

it("MAX_ID_FANOUT is a sane cap", () => {
    expect(MAX_ID_FANOUT).toBeGreaterThanOrEqual(25);
    expect(MAX_ID_FANOUT).toBeLessThanOrEqual(500);
});

describe("parentFanoutOrder", () => {
    it("is newest first for a query without a sort", () => {
        expect(parentFanoutOrder({ limit: 50 } as any, false)).toBe("desc");
        expect(parentFanoutOrder({ limit: 50, sort: [] } as any, false)).toBe("desc");
    });

    it("declines an unsorted CMS query, which can match drafts without a publishDate", () => {
        expect(parentFanoutOrder({ limit: 50 } as any, true)).toBeUndefined();
        expect(parentFanoutOrder({ limit: 50, sort: [] } as any, true)).toBeUndefined();
    });

    it("keeps a publishDate sort in either direction, in CMS mode too", () => {
        for (const cms of [false, true]) {
            expect(
                parentFanoutOrder({ limit: 50, sort: [{ publishDate: "asc" }] } as any, cms),
            ).toBe("asc");
            expect(
                parentFanoutOrder({ limit: 50, sort: [{ publishDate: "desc" }] } as any, cms),
            ).toBe("desc");
        }
    });

    it("declines any other sort, and a query without a numeric limit", () => {
        expect(
            parentFanoutOrder({ limit: 50, sort: [{ title: "asc" }] } as any, false),
        ).toBeUndefined();
        expect(
            parentFanoutOrder(
                { limit: 50, sort: [{ publishDate: "desc" }, { title: "asc" }] } as any,
                false,
            ),
        ).toBeUndefined();
        expect(
            parentFanoutOrder({ sort: [{ publishDate: "desc" }] } as any, false),
        ).toBeUndefined();
    });
});

describe("runParentIdFanout", () => {
    const query = (extra: any = {}) => ({
        selector: {
            $and: [
                { type: "content" },
                { parentId: { $in: ["p1", "p2", "p1"] } },
                { status: "published" },
            ],
        },
        use_index: "content-publishDate-index",
        limit: 3,
        ...extra,
    });
    // p1 has docs published at 10 and 30, p2 at 20 and 30
    const docsByParent: Record<string, any[]> = {
        p1: [
            { _id: "a", publishDate: 10, updatedTimeUtc: 1 },
            { _id: "c", publishDate: 30, updatedTimeUtc: 3 },
        ],
        p2: [
            { _id: "b", publishDate: 20, updatedTimeUtc: 2 },
            { _id: "d", publishDate: 30, updatedTimeUtc: 4 },
        ],
    };
    const execFind = () =>
        jest.fn(async (sub: any) => {
            const parent = sub.selector.$and.find((c: any) => typeof c.parentId === "string");
            return {
                docs: docsByParent[parent.parentId],
                execution_stats: { total_docs_examined: 2 },
            };
        });

    it("seeks each parent once on the parentId index, keeping the other conditions", async () => {
        const q = query();
        const hit = findParentIdInList(q.selector.$and)!;
        const find = execFind();

        await runParentIdFanout(q as any, hit, "desc", find);

        expect(find).toHaveBeenCalledTimes(2);
        for (const [sub] of find.mock.calls as any[]) {
            expect(sub.use_index).toBe("content-parentId-publishDate-index");
            expect(sub.sort).toEqual([{ publishDate: "desc" }]);
            expect(sub.limit).toBe(3);
            expect(sub.selector.$and).toContainEqual({ status: "published" });
            expect(sub.selector.$and.some((c: any) => c.parentId?.$in)).toBe(false);
        }
    });

    it("merges newest first, ties by _id, cut to the limit, and sums the stats", async () => {
        const q = query();
        const res = await runParentIdFanout(
            q as any,
            findParentIdInList(q.selector.$and)!,
            "desc",
            execFind(),
        );

        expect(res.docs.map((d: any) => d._id)).toEqual(["d", "c", "b"]);
        expect(res.execution_stats?.total_docs_examined).toBe(4);
        expect(res.execution_stats?.results_returned).toBe(3);
    });

    it("merges oldest first for an ascending sort", async () => {
        const q = query({ sort: [{ publishDate: "asc" }] });
        const res = await runParentIdFanout(
            q as any,
            findParentIdInList(q.selector.$and)!,
            "asc",
            execFind(),
        );

        expect(res.docs.map((d: any) => d._id)).toEqual(["a", "b", "c"]);
    });
});

it("MAX_PARENT_FANOUT covers the lists the app no longer splits itself", () => {
    expect(MAX_PARENT_FANOUT).toBeGreaterThan(25);
});
