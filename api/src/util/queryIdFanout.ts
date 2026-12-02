import { DbQueryResult } from "../db/db.service";
import { MongoQueryDto } from "../dto/MongoQueryDto";
import { MongoSelectorDto } from "../dto/MongoSelectorDto";

/**
 * CouchDB Mango cannot seek the primary index for `_id: { $in: [...] }` — it always
 * falls back to a partition scan (measured: ~2.4k docs examined for 25 results).
 * A per-id `_id: { $eq }` query is a direct document lookup, so fanning the list out
 * into one query each and merging is dramatically cheaper. Mirrors the parentId
 * fan-out shape; the permission/status/language filters ride along on each sub-query
 * unchanged, so CouchDB still enforces them.
 */

/** Above this the request storm outweighs the saved scan — fall back to the single query. */
export const MAX_ID_FANOUT = 50;

/**
 * Concurrent CouchDB round trips per fan-out. Kept low on purpose: a page load fires
 * many /query requests at once, and each id-list here multiplies into this many more —
 * a high cap starves the connection pool and drags every concurrent query down. Each
 * sub-query is a ~1-doc primary-index lookup, so a small pipeline is plenty.
 */
export const ID_FANOUT_CONCURRENCY = 4;

/**
 * Above this many parents one query beats the per-parent seeks: a long list matches many
 * documents, so CouchDB's walk in date order fills the limit early. The app already splits
 * lists of up to 25 parents itself (`FANOUT_MAX_PARENTS` in shared), so the lists that reach
 * the API are the longer ones.
 */
export const MAX_PARENT_FANOUT = 150;

/** Serves a `parentId` equality in `publishDate` order — one seek per parent. */
const PARENT_ID_INDEX = "content-parentId-publishDate-index";

/**
 * Serves a `type` + `_id` equality — one seek per id. Left to choose, CouchDB serves that
 * selector from `type-index`, which walks every document of the type for each id.
 */
const TYPE_ID_INDEX = "type-id-index";

type ListHit = { clause: MongoSelectorDto; ids: string[] };

/**
 * Locate a top-level `{ _id: { $in: [...strings] } }` clause in an expanded `$and`.
 * Returns the clause (for identity replacement) and its string ids, or `undefined`
 * when the selector isn't a plain id-list shape.
 */
export function findIdInList(and: MongoSelectorDto[] | undefined): ListHit | undefined {
    return findInList(and, "_id");
}

/** Same as {@link findIdInList}, for a `{ parentId: { $in: [...strings] } }` clause. */
export function findParentIdInList(and: MongoSelectorDto[] | undefined): ListHit | undefined {
    return findInList(and, "parentId");
}

function findInList(and: MongoSelectorDto[] | undefined, field: string): ListHit | undefined {
    for (const clause of and ?? []) {
        const criteria = (clause as Record<string, unknown>)[field];
        if (!criteria || typeof criteria !== "object" || Array.isArray(criteria)) continue;
        if (Object.keys(clause).length !== 1) continue;
        // `$in` must be the only operator: the split replaces the whole clause, so a sibling
        // such as `$ne` would be dropped.
        if (Object.keys(criteria).length !== 1) continue;
        const $in = (criteria as Record<string, unknown>).$in;
        if (!Array.isArray($in) || $in.length === 0) continue;
        if (!$in.every((v) => typeof v === "string")) continue;
        return { clause, ids: [...new Set($in as string[])] };
    }
    return undefined;
}

async function mapWithConcurrency<T, R>(
    items: T[],
    limit: number,
    fn: (item: T) => Promise<R>,
): Promise<R[]> {
    const out: R[] = new Array(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
            const i = next++;
            out[i] = await fn(items[i]);
        }
    });
    await Promise.all(workers);
    return out;
}

function blockRange(docs: { updatedTimeUtc?: number }[]): { blockStart: number; blockEnd: number } {
    if (!docs.length) return { blockStart: 0, blockEnd: 0 };
    const times = docs.map((d) => d.updatedTimeUtc ?? 0);
    return { blockStart: Math.max(...times), blockEnd: Math.min(...times) };
}

/**
 * Fan a located id-list into per-id equality queries, run them with bounded
 * concurrency, and merge. Sort (when present on the original query) and limit are
 * re-applied to the merged set. `execFind` is `DbService.executeFindQuery`.
 */
export async function runIdListFanout(
    query: MongoQueryDto,
    hit: ListHit,
    execFind: (q: MongoQueryDto) => Promise<DbQueryResult>,
): Promise<DbQueryResult> {
    const results = await mapWithConcurrency(hit.ids, ID_FANOUT_CONCURRENCY, (id) => {
        // Replaces the original's `use_index`, which serves the whole list, not one id.
        const sub = { ...query, selector: undefined, use_index: TYPE_ID_INDEX } as any;
        sub.selector = {
            $and: (query.selector.$and ?? []).map((c) =>
                c === hit.clause ? { _id: { $eq: id } } : c,
            ),
        };
        return execFind(sub);
    });

    const seen = new Set<string>();
    let docs = results
        .flatMap((r) => r.docs ?? [])
        .filter((d: any) => !seen.has(d._id) && (seen.add(d._id), true));

    const sort = (query as any).sort as Record<string, "asc" | "desc">[] | undefined;
    if (Array.isArray(sort) && sort.length) {
        const [field, dir] = Object.entries(sort[0])[0];
        docs = [...docs].sort((a: any, b: any) =>
            a[field] === b[field] ? 0 : (a[field] < b[field] ? -1 : 1) * (dir === "desc" ? -1 : 1),
        );
    }
    if (typeof query.limit === "number") docs = docs.slice(0, query.limit);

    return merged(results, docs);
}

/**
 * The order a parent fan-out returns, or `undefined` when it can't stand in for the query:
 * it needs a numeric limit, and a sort by `publishDate` alone (the only order the parentId
 * index serves). A query with no sort gets newest first, which is as valid as any order —
 * except in CMS mode, where it can match drafts without a `publishDate`, which that index
 * leaves out.
 */
export function parentFanoutOrder(query: MongoQueryDto, cms: boolean): "asc" | "desc" | undefined {
    if (typeof query.limit !== "number") return undefined;
    const sort = query.sort;
    if (!Array.isArray(sort) || sort.length === 0) return cms ? undefined : "desc";
    if (sort.length !== 1 || !sort[0] || typeof sort[0] !== "object") return undefined;
    const entries = Object.entries(sort[0]);
    if (entries.length !== 1 || entries[0][0] !== "publishDate") return undefined;
    const dir = entries[0][1];
    return dir === "asc" || dir === "desc" ? dir : undefined;
}

/**
 * Fan a content query's parent list into one seek per parent on the parentId index, then
 * merge in `order` and cut to the limit. A single query can't use that index for a list of
 * parents and a date order together, so CouchDB walks content in date order until the limit
 * fills — nearly all of it when the parents have few documents. Mirrors the app's own
 * per-parent split (`planRemoteContentQueries` in shared).
 */
export async function runParentIdFanout(
    query: MongoQueryDto,
    hit: ListHit,
    order: "asc" | "desc",
    execFind: (q: MongoQueryDto) => Promise<DbQueryResult>,
): Promise<DbQueryResult> {
    const results = await mapWithConcurrency(hit.ids, ID_FANOUT_CONCURRENCY, (id) =>
        execFind({
            ...query,
            selector: {
                $and: (query.selector.$and ?? []).map((c) =>
                    c === hit.clause ? { parentId: id } : c,
                ),
            },
            sort: [{ publishDate: order }],
            use_index: PARENT_ID_INDEX,
        } as MongoQueryDto),
    );

    // Ties on publishDate fall back to _id, in the same direction as a CouchDB index walk.
    const dir = order === "asc" ? 1 : -1;
    const byOrder = (a: any, b: any) =>
        dir * (a.publishDate - b.publishDate || (a._id < b._id ? -1 : a._id > b._id ? 1 : 0));
    const docs = results
        .flatMap((r) => r.docs ?? [])
        .sort(byOrder)
        .slice(0, query.limit);

    return merged(results, docs);
}

/** A fan-out's merged result, with its sub-queries' execution stats summed. */
function merged(results: DbQueryResult[], docs: any[]): DbQueryResult {
    const stat = (key: string) =>
        results.reduce((sum, r) => sum + ((r.execution_stats as any)?.[key] ?? 0), 0);

    return {
        docs,
        execution_stats: {
            total_keys_examined: stat("total_keys_examined"),
            total_docs_examined: stat("total_docs_examined"),
            execution_time_ms: stat("execution_time_ms"),
            results_returned: docs.length,
        },
        ...blockRange(docs),
    } as DbQueryResult;
}
