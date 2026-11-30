/**
 * In-memory stand-in for a partitioned CouchDB database behind nano's DocumentScope.
 *
 * Client-side costs that the real API pays are reproduced on purpose so CPU/memory
 * numbers stay honest: insert() serialises the body (nano JSON.stringify) and get()
 * parses a JSON response body. Server-side work (MVCC check, storage) is kept minimal
 * and identical for every caller, so it cancels out against the raw-driver baseline.
 */
export type MockDbOptions = {
    /** Fixed simulated round-trip in ms (0 = resolve on the microtask queue). */
    latencyMs?: number;
    /** Extra uniformly random latency in ms, used to interleave concurrent writers. */
    jitterMs?: number;
    rand?: () => number;
};

type Entry = { rev: string; gen: number; json: string; type: string; updatedTimeUtc: number };

export type MockDbStats = {
    get: number;
    notFound: number;
    insert: number;
    conflict: number;
    find: number;
};

function httpError(statusCode: number, error: string) {
    return Object.assign(new Error(error), { statusCode, error });
}

export class MockUserDataDb {
    readonly stats: MockDbStats = { get: 0, notFound: 0, insert: 0, conflict: 0, find: 0 };
    private readonly docs = new Map<string, Entry>();
    private readonly partitions = new Map<string, Set<string>>();
    private revCounter = 0;
    private readonly latency: number;
    private readonly jitter: number;
    private readonly rand: () => number;

    constructor(opts: MockDbOptions = {}) {
        this.latency = opts.latencyMs ?? 0;
        this.jitter = opts.jitterMs ?? 0;
        this.rand = opts.rand ?? Math.random;
    }

    get size(): number {
        return this.docs.size;
    }

    resetStats(): void {
        for (const key of Object.keys(this.stats)) this.stats[key] = 0;
    }

    private wait(): Promise<void> | void {
        if (this.latency <= 0 && this.jitter <= 0) return;
        const ms = this.latency + this.rand() * this.jitter;
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    async info() {
        await this.wait();
        return {
            db_name: "user-data-mock",
            doc_count: this.docs.size,
            props: { partitioned: true },
        };
    }

    async get(id: string): Promise<any> {
        await this.wait();
        this.stats.get++;
        const entry = this.docs.get(id);
        if (!entry) {
            this.stats.notFound++;
            throw httpError(404, "not_found");
        }
        // Real responses carry _rev inline; parse + assign is the client-side equivalent.
        const doc = JSON.parse(entry.json);
        doc._rev = entry.rev;
        return doc;
    }

    async insert(doc: any): Promise<{ ok: true; id: string; rev: string }> {
        const body = JSON.stringify(doc); // nano serialises before the request leaves
        await this.wait();
        this.stats.insert++;
        const id: string = doc._id;
        const current = this.docs.get(id);
        // CouchDB MVCC: create needs no _rev, update needs the current one.
        if (current ? doc._rev !== current.rev : doc._rev != null) {
            this.stats.conflict++;
            throw httpError(409, "conflict");
        }
        const gen = (current?.gen ?? 0) + 1;
        const rev = `${gen}-${(++this.revCounter).toString(16).padStart(32, "0")}`;
        this.docs.set(id, {
            rev,
            gen,
            json: body,
            type: doc.type,
            updatedTimeUtc: doc.updatedTimeUtc ?? 0,
        });
        if (!current) {
            const partition = id.slice(0, id.indexOf(":"));
            let ids = this.partitions.get(partition);
            if (!ids) this.partitions.set(partition, (ids = new Set()));
            ids.add(id);
        }
        return { ok: true, id, rev };
    }

    /** Supports the selectors the sync protocol sends: type plus an updatedTimeUtc range. */
    async partitionedFind(partition: string, query: any): Promise<any> {
        await this.wait();
        this.stats.find++;
        const sel = query.selector ?? {};
        const cursor = sel.updatedTimeUtc ?? {};
        const hits: Entry[] = [];
        for (const id of this.partitions.get(partition) ?? []) {
            const e = this.docs.get(id);
            if (sel.type && e.type !== sel.type) continue;
            if (cursor.$gt != null && !(e.updatedTimeUtc > cursor.$gt)) continue;
            if (cursor.$gte != null && !(e.updatedTimeUtc >= cursor.$gte)) continue;
            if (cursor.$lt != null && !(e.updatedTimeUtc < cursor.$lt)) continue;
            if (cursor.$lte != null && !(e.updatedTimeUtc <= cursor.$lte)) continue;
            hits.push(e);
        }
        const asc = query.sort?.[0]?.updatedTimeUtc === "asc";
        hits.sort((a, b) => (asc ? 1 : -1) * (a.updatedTimeUtc - b.updatedTimeUtc));
        const page = hits.slice(0, query.limit ?? 25);
        // Build the wire body the way CouchDB would, then parse it like nano does.
        const body = `{"docs":[${page
            .map((e) => `${e.json.slice(0, -1)},"_rev":"${e.rev}"}`)
            .join(",")}],"bookmark":"nil"}`;
        return JSON.parse(body);
    }

    /** Test helper: current stored document without touching stats. */
    peek(id: string): any {
        const e = this.docs.get(id);
        return e ? { ...JSON.parse(e.json), _rev: e.rev } : undefined;
    }
}
