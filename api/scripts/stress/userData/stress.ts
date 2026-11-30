/**
 * Stress test and micro-profile for UserDataDbService (src/userData/userDataDb.service.ts).
 *
 *   npm run stress:userdata -- [--owners=200] [--per-owner=250] [--concurrency=64]
 *                              [--latency=0] [--jitter=0] [--seed=42] [--json=out.json] [--quick]
 *
 * Part 1 (micro): sequential, zero-latency runs of each write path, reporting CPU ns/op and
 *   bytes allocated per op, next to a raw-driver floor (the same get/insert calls with no
 *   service logic). "overhead" = service - floor is what the service itself costs.
 * Part 2 (macro): concurrent load over a synthetic dataset, reporting throughput, latency
 *   percentiles, CPU, peak/retained heap and GC, then a contention run that checks the
 *   newest activity always wins under racing writers and 409 retries.
 */
import * as v8 from "v8";
import { performance, PerformanceObserver } from "perf_hooks";
import { UserDataDbService } from "../../../src/userData/userDataDb.service";
import { UserActivityDto } from "../../../src/dto/UserActivityDto";
import { MockUserDataDb, MockDbOptions } from "./mockUserDataDb";
import {
    DatasetOptions,
    generateDataset,
    makeActivity,
    newerVersion,
    olderVersion,
    ownerId,
    prng,
} from "./syntheticData";

const gc: () => void = (global as any).gc;
if (!gc) {
    console.error("Run with --expose-gc (npm run stress:userdata does this).");
    process.exit(1);
}

// ---------- CLI ----------
const argv = process.argv.slice(2);
const num = (name: string, def: number) => {
    const hit = argv.find((a) => a.startsWith(`--${name}=`));
    return hit ? Number(hit.split("=")[1]) : def;
};
const str = (name: string) => argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const quick = argv.includes("--quick");
const cfg = {
    seed: num("seed", 42),
    owners: num("owners", quick ? 40 : 200),
    perOwner: num("per-owner", quick ? 100 : 250),
    concurrency: num("concurrency", 64),
    latency: num("latency", 0),
    jitter: num("jitter", 0),
    microOps: num("micro-ops", quick ? 2000 : 5000),
    hotIds: num("hot-ids", 50),
    writersPerId: num("writers", 40),
};

// ---------- instrumentation ----------
const gcStats = { count: 0, ms: 0 };
new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
        gcStats.count++;
        gcStats.ms += e.duration;
    }
}).observe({ entryTypes: ["gc"] });
const heapUsed = () => v8.getHeapStatistics().used_heap_size;
// GC observer entries are delivered on a later timer tick, not setImmediate.
const flush = () => new Promise((r) => setTimeout(r, 15));
const mb = (b: number) => +(b / 1048576).toFixed(2);

function makeService(db: MockUserDataDb): UserDataDbService {
    const config = { get: () => undefined } as any;
    const logger = { info() {}, error() {}, warn() {} } as any;
    const svc = new UserDataDbService(config, logger);
    // Skip initialize(): it only checks config and installs design docs.
    (svc as any).connection = db;
    (svc as any).available = true;
    return svc;
}

// ---------- Part 1: micro ----------
type Flow = "insert-new" | "replay-equal" | "update-newer" | "stale-older";
type MicroRow = {
    flow: Flow;
    "svc ns/op": number;
    "floor ns/op": number;
    "overhead ns/op": number;
    "svc B/op": number;
    "floor B/op": number;
    "overhead B/op": number;
};

/**
 * Prepare `n` inputs for a flow on a fresh DB. Input building happens outside the measured
 * window. Returns the service op and the raw-driver floor op for the same calls.
 */
async function prepareFlow(flow: Flow, n: number, seed: number) {
    const db = new MockUserDataDb();
    const svc = makeService(db);
    const rand = prng(seed);
    const opts: DatasetOptions = {
        seed,
        owners: 1,
        activitiesPerOwner: n,
        posts: n * 50,
        minQuote: 20,
        maxQuote: 600,
    };
    const owner = ownerId(seed);
    const base: UserActivityDto[] = [];
    const ids = new Set<string>();
    while (base.length < n) {
        const d = makeActivity(rand, opts, 1_700_000_000_000 + base.length);
        if (ids.has(d._id)) continue;
        ids.add(d._id);
        base.push(d);
    }
    if (flow !== "insert-new") for (const d of base) await svc.upsert(owner, d);
    const inputs =
        flow === "update-newer"
            ? base.map((d) => newerVersion(d, rand))
            : flow === "stale-older"
              ? base.map(olderVersion)
              : base;
    // Floor: exactly the driver calls this flow makes, with pre-built write bodies.
    const floorDb = new MockUserDataDb();
    if (flow !== "insert-new")
        for (const d of base) await floorDb.insert({ ...d, _id: `${owner}:${d._id}` });
    const floorBodies = inputs.map((d) => ({ ...d, _id: `${owner}:${d._id}`, _rev: undefined }));
    const floorKeys = floorBodies.map((b) => b._id);
    const writes = flow === "insert-new" || flow === "update-newer";
    return {
        svcOp: (i: number) => svc.upsert(owner, inputs[i]),
        floorOp: async (i: number) => {
            let stored: any;
            try {
                stored = await floorDb.get(floorKeys[i]);
            } catch {
                stored = undefined;
            }
            if (writes) {
                floorBodies[i]._rev = stored?._rev;
                await floorDb.insert(floorBodies[i]);
            }
        },
    };
}

async function timeSeq(op: (i: number) => Promise<unknown>, n: number) {
    gc();
    await flush();
    const cpu0 = process.cpuUsage();
    for (let i = 0; i < n; i++) await op(i);
    const cpu = process.cpuUsage(cpu0);
    return ((cpu.user + cpu.system) * 1000) / n;
}

/** Bytes allocated per op: heap growth over a batch in which no GC ran (min of trials). */
async function allocSeq(op: (i: number) => Promise<unknown>, n: number) {
    let best = Infinity;
    let k = 0; // each trial consumes fresh inputs so writes really happen
    for (let trial = 0; trial < 8; trial++) {
        gc();
        await flush();
        const c0 = gcStats.count;
        const h0 = heapUsed();
        for (let i = 0; i < n; i++) await op(k++);
        const h1 = heapUsed();
        await flush();
        if (gcStats.count === c0) best = Math.min(best, (h1 - h0) / n);
        if (best !== Infinity && trial >= 2) break;
    }
    return best === Infinity ? NaN : Math.round(best);
}

async function micro(): Promise<MicroRow[]> {
    const flows: Flow[] = ["insert-new", "replay-equal", "update-newer", "stale-older"];
    const rows: MicroRow[] = [];
    const n = cfg.microOps;
    const allocN = Math.min(500, n);
    for (const flow of flows) {
        // Warm-up so the JIT has optimised both paths before measurement.
        const warm = await prepareFlow(flow, 2000, 7);
        for (let i = 0; i < 2000; i++) {
            await warm.svcOp(i);
            await warm.floorOp(i);
        }
        // CPU: median of 5 runs, each on freshly prepared state.
        const svcT: number[] = [];
        const floorT: number[] = [];
        for (let r = 0; r < 5; r++) {
            const p = await prepareFlow(flow, n, 100 + r);
            svcT.push(await timeSeq(p.svcOp, n));
            floorT.push(await timeSeq(p.floorOp, n));
        }
        const median = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1];
        // Allocation: inputs for 8 trial batches; allocSeq never reuses one.
        const pa = await prepareFlow(flow, allocN * 8, 900);
        const svcB = await allocSeq(pa.svcOp, allocN);
        const pf = await prepareFlow(flow, allocN * 8, 901);
        const floorB = await allocSeq(pf.floorOp, allocN);
        const svcNs = Math.round(median(svcT));
        const floorNs = Math.round(median(floorT));
        rows.push({
            flow,
            "svc ns/op": svcNs,
            "floor ns/op": floorNs,
            "overhead ns/op": svcNs - floorNs,
            "svc B/op": svcB,
            "floor B/op": floorB,
            "overhead B/op": svcB - floorB,
        });
    }
    return rows;
}

// ---------- Part 2: macro ----------
type MacroRow = {
    scenario: string;
    ops: number;
    "ops/s": number;
    "p50 ms": number;
    "p99 ms": number;
    "max ms": number;
    "cpu µs/op": number;
    "peak heap MB": number;
    "retained MB": number;
    "gc n": number;
    "gc ms": number;
    gets: number;
    inserts: number;
    "409s": number;
    stale: number;
    errors: number;
};

async function pool(n: number, concurrency: number, op: (i: number) => Promise<unknown>) {
    const lat = new Float64Array(n);
    let next = 0;
    let errors = 0;
    let stale = 0;
    const worker = async () => {
        for (let i = next++; i < n; i = next++) {
            const t = performance.now();
            try {
                const r: any = await op(i);
                if (r?.stale) stale++;
            } catch {
                errors++;
            }
            lat[i] = performance.now() - t;
        }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, n) }, worker));
    return { lat, errors, stale };
}

async function scenario(
    name: string,
    db: MockUserDataDb,
    n: number,
    concurrency: number,
    op: (i: number) => Promise<unknown>,
): Promise<MacroRow> {
    gc();
    await flush();
    db.resetStats();
    const base = heapUsed();
    let peak = base;
    const sampler = setInterval(() => {
        const h = heapUsed();
        if (h > peak) peak = h;
    }, 10);
    const gc0 = { ...gcStats };
    const cpu0 = process.cpuUsage();
    const t0 = performance.now();
    const { lat, errors, stale } = await pool(n, concurrency, op);
    const wall = performance.now() - t0;
    const cpu = process.cpuUsage(cpu0);
    clearInterval(sampler);
    peak = Math.max(peak, heapUsed());
    await flush();
    const gcN = gcStats.count - gc0.count;
    const gcMs = gcStats.ms - gc0.ms;
    gc();
    const retained = heapUsed() - base;
    lat.sort();
    const pct = (p: number) => +lat[Math.min(n - 1, Math.floor(p * n))].toFixed(3);
    return {
        scenario: name,
        ops: n,
        "ops/s": Math.round((n / wall) * 1000),
        "p50 ms": pct(0.5),
        "p99 ms": pct(0.99),
        "max ms": +lat[n - 1].toFixed(3),
        "cpu µs/op": +((cpu.user + cpu.system) / n).toFixed(2),
        "peak heap MB": mb(peak - base),
        "retained MB": mb(retained),
        "gc n": gcN,
        "gc ms": +gcMs.toFixed(1),
        gets: db.stats.get,
        inserts: db.stats.insert,
        "409s": db.stats.conflict,
        stale,
        errors,
    };
}

async function macro(): Promise<{ rows: MacroRow[]; contention: Record<string, unknown> }> {
    const dsOpts: DatasetOptions = {
        seed: cfg.seed,
        owners: cfg.owners,
        activitiesPerOwner: cfg.perOwner,
        posts: Math.max(500, cfg.perOwner * 4),
        minQuote: 20,
        maxQuote: 600,
    };
    const ds = generateDataset(dsOpts);
    const flat: { owner: string; doc: UserActivityDto }[] = [];
    ds.activities.forEach((list, o) =>
        list.forEach((doc) => flat.push({ owner: ds.owners[o], doc })),
    );
    // Interleave owners like real traffic.
    const rand = prng(cfg.seed + 1);
    for (let i = flat.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [flat[i], flat[j]] = [flat[j], flat[i]];
    }
    const dbOpts: MockDbOptions = { latencyMs: cfg.latency, jitterMs: cfg.jitter, rand };
    const db = new MockUserDataDb(dbOpts);
    const svc = makeService(db);
    const rows: MacroRow[] = [];
    const n = flat.length;
    const c = cfg.concurrency;

    rows.push(
        await scenario("insert-new", db, n, c, (i) => svc.upsert(flat[i].owner, flat[i].doc)),
    );
    rows.push(
        await scenario("replay-equal", db, n, c, (i) => svc.upsert(flat[i].owner, flat[i].doc)),
    );
    const newer = flat.map((f) => newerVersion(f.doc, rand));
    rows.push(await scenario("update-newer", db, n, c, (i) => svc.upsert(flat[i].owner, newer[i])));
    const older = flat.map((f) => olderVersion(f.doc));
    rows.push(await scenario("stale-older", db, n, c, (i) => svc.upsert(flat[i].owner, older[i])));
    const types = ["viewed", "liked", "highlighted"];
    rows.push(
        await scenario("query-page", db, ds.owners.length * 3, c, (i) =>
            svc.partitionedFind(ds.owners[i % ds.owners.length], {
                selector: { type: types[i % 3], updatedTimeUtc: { $gt: 0 } },
                limit: 500,
                sort: [{ updatedTimeUtc: "desc" }],
            }),
        ),
    );

    // Contention: many writers race on few ids with jittered latency to force 409 retries.
    const hotDb = new MockUserDataDb({
        latencyMs: Math.max(cfg.latency, 0.2),
        jitterMs: Math.max(cfg.jitter, 2),
        rand,
    });
    const hotSvc = makeService(hotDb);
    const owner = ownerId(999_999);
    const hot = ds.activities[0].slice(0, cfg.hotIds);
    const writes: UserActivityDto[] = [];
    const times = Array.from({ length: hot.length * cfg.writersPerId }, (_, i) => i);
    for (let i = times.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [times[i], times[j]] = [times[j], times[i]];
    }
    hot.forEach((d, h) => {
        for (let w = 0; w < cfg.writersPerId; w++) {
            const t = 1_800_000_000_000 + times[h * cfg.writersPerId + w];
            writes.push({ ...d, activityTimeUtc: t, deleted: w % 2 ? true : undefined } as any);
        }
    });
    for (let i = writes.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [writes[i], writes[j]] = [writes[j], writes[i]];
    }
    const contRow = await scenario("contention", hotDb, writes.length, writes.length, (i) =>
        hotSvc.upsert(owner, writes[i]),
    );
    rows.push(contRow);
    // Invariant: the stored doc is the newest activity submitted for each id.
    let wrong = 0;
    for (const d of hot) {
        const newest = writes
            .filter((w) => w._id === d._id)
            .reduce((a, b) => (b.activityTimeUtc > a.activityTimeUtc ? b : a));
        const stored = hotDb.peek(`${owner}:${d._id}`);
        if (
            stored?.activityTimeUtc !== newest.activityTimeUtc ||
            !!stored.deleted !== !!newest.deleted
        )
            wrong++;
    }
    return {
        rows,
        contention: {
            hotIds: hot.length,
            writersPerId: cfg.writersPerId,
            conflicts: hotDb.stats.conflict,
            retryErrors: contRow.errors,
            idsWithWrongWinner: wrong,
        },
    };
}

async function main() {
    console.log(
        `Node ${process.version} | ${JSON.stringify(cfg)}\nGenerating synthetic data and warming up…`,
    );
    const microRows = await micro();
    console.log(
        "\nMicro (sequential, 0 ms latency; floor = same driver calls without the service)",
    );
    console.table(microRows);
    const { rows, contention } = await macro();
    console.log(
        `\nMacro (concurrency ${cfg.concurrency}, latency ${cfg.latency}±${cfg.jitter} ms, ` +
            `${cfg.owners} owners × ${cfg.perOwner} activities)`,
    );
    console.table(rows);
    console.log("Contention correctness:", contention);
    const out = str("json");
    if (out) {
        require("fs").writeFileSync(
            out,
            JSON.stringify({ cfg, micro: microRows, macro: rows, contention }, null, 2),
        );
        console.log(`Wrote ${out}`);
    }
    if (contention.idsWithWrongWinner || contention.retryErrors) process.exitCode = 1;
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
