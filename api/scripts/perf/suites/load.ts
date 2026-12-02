import { CatalogueEntry } from "../catalogue";
import { PerfConfig } from "../lib/config";
import { PerfContext } from "../lib/context";
import { ApiClient, Timed } from "../lib/http";
import { distribution, r } from "../lib/stats";

/** A burst of requests one client sends together, replayed by many simulated clients at once. */
export type LoadScenario = {
    id: string;
    label: string;
    entries: CatalogueEntry[];
};

export type LoadRow = {
    scenario: string;
    label: string;
    concurrency: number;
    sessions: number;
    requestsPerSession: number;
    requests: number;
    errors: number;
    sessionsPerSec: number;
    requestsPerSec: number;
    /** Time until a client's whole burst has answered: what a user waits for on app open. */
    sessionP50: number;
    sessionP95: number;
    requestP50: number;
    requestP95: number;
    /** Mean of (client ms − server handler ms) over traced requests. */
    queueMs: number;
    serverP95: number;
    dbMs: number;
    /** The request shape with the worst p95 at this level: the one holding the burst up. */
    slowest?: { id: string; p95: number };
    firstError?: string;
};

export const LOAD_SCENARIOS = ["app-open", "app-first-open", "sync-app", "sync-cms", "hybrid"];

/**
 * Scenarios are cut from the catalogue, so they send exactly the shapes the latency suite
 * measures one at a time. Synthetic shapes and expected rejections are left out: they are
 * not traffic. CMS sync needs CmsView, so the anonymous identity skips it.
 */
export function buildLoadScenarios(
    entries: CatalogueEntry[],
    context: PerfContext,
    wanted: string[],
): LoadScenario[] {
    const usable = entries.filter(
        (e) =>
            !e.expectStatus &&
            !e.source.startsWith("synthetic") &&
            !(context.anonymous && e.requiresCmsView),
    );
    const syncApp = usable.filter((e) => e.group === "sync (app)");
    const syncAppIncremental = syncApp.filter((e) => !e.id.endsWith("-first"));
    const syncAppFirst = syncApp.filter((e) => e.id.endsWith("-first"));
    const syncCms = usable.filter((e) => e.group === "sync (cms)" && !e.id.endsWith("-first"));
    const hybrid = usable.filter((e) => e.group === "hybridQuery");
    const search = usable.filter((e) => e.id === "fts-common");

    const all: LoadScenario[] = [
        {
            id: "app-open",
            label: "returning app open — incremental sync + hybrid queries + one search",
            entries: [...syncAppIncremental, ...hybrid, ...search],
        },
        {
            id: "app-first-open",
            label: "fresh install — full-window sync + hybrid queries",
            entries: [...syncAppFirst, ...hybrid],
        },
        { id: "sync-app", label: "app incremental sync only", entries: syncAppIncremental },
        { id: "sync-cms", label: "CMS incremental sync only", entries: syncCms },
        { id: "hybrid", label: "app hybridQuery reads only", entries: hybrid },
    ];
    return all.filter((s) => wanted.includes(s.id) && s.entries.length);
}

/**
 * Mixed load: each simulated client fires a scenario's whole burst at once, as a client does
 * on open, and the suite keeps `concurrency` clients doing that until `sessions` bursts have
 * run. Unlike the concurrency suite, sync and hybridQuery shapes contend with each other here,
 * which is how CouchDB actually sees them.
 */
export async function runLoadSuite(
    api: ApiClient,
    scenarios: LoadScenario[],
    config: PerfConfig,
    onProgress?: (scenario: string, concurrency: number) => void,
): Promise<LoadRow[]> {
    const rows: LoadRow[] = [];

    for (const scenario of scenarios) {
        for (const concurrency of config.concurrency) {
            onProgress?.(scenario.id, concurrency);
            rows.push(
                await runLevel(api, scenario, concurrency, config.loadSessions, config.loadSeconds),
            );
        }
    }

    return rows;
}

async function runLevel(
    api: ApiClient,
    scenario: LoadScenario,
    concurrency: number,
    sessions: number,
    seconds?: number,
): Promise<LoadRow> {
    const sessionMs: number[] = [];
    const requestMs: number[] = [];
    const serverMs: number[] = [];
    const dbMs: number[] = [];
    const queue: number[] = [];
    const perEntry = new Map<string, number[]>();
    let errors = 0;
    let firstError: string | undefined;
    let started = 0;

    const fire = (entry: CatalogueEntry): Promise<Timed> =>
        entry.method === "GET" ? api.get(entry.path) : api.post(entry.path, entry.body);

    const deadline = seconds ? performance.now() + seconds * 1000 : undefined;
    const more = () => (deadline ? performance.now() < deadline : started < sessions);

    const worker = async () => {
        while (more()) {
            started++;
            const t0 = performance.now();
            const results = await Promise.all(
                scenario.entries.map(async (entry) => ({ entry, res: await fire(entry) })),
            );
            sessionMs.push(performance.now() - t0);

            for (const { entry, res } of results) {
                requestMs.push(res.ms);
                if (!perEntry.has(entry.id)) perEntry.set(entry.id, []);
                perEntry.get(entry.id)!.push(res.ms);
                if (res.status !== 200) {
                    errors++;
                    firstError ??= `${entry.id}: ${res.status} ${res.error ?? ""}`.slice(0, 200);
                }
                if (res.trace) {
                    serverMs.push(res.trace.t);
                    dbMs.push(res.trace.db?.ms ?? 0);
                    queue.push(Math.max(0, res.ms - res.trace.t));
                }
            }
        }
    };

    const t0 = performance.now();
    await Promise.all(Array.from({ length: concurrency }, worker));
    const elapsedSec = (performance.now() - t0) / 1000;

    const session = distribution(sessionMs);
    const request = distribution(requestMs);
    let slowest: LoadRow["slowest"];
    for (const [id, ms] of perEntry) {
        const p95 = distribution(ms).p95;
        if (!slowest || p95 > slowest.p95) slowest = { id, p95 };
    }

    return {
        scenario: scenario.id,
        label: scenario.label,
        concurrency,
        sessions: sessionMs.length,
        requestsPerSession: scenario.entries.length,
        requests: requestMs.length,
        errors,
        sessionsPerSec: r(sessionMs.length / elapsedSec),
        requestsPerSec: r(requestMs.length / elapsedSec),
        sessionP50: session.p50,
        sessionP95: session.p95,
        requestP50: request.p50,
        requestP95: request.p95,
        queueMs: distribution(queue).mean,
        serverP95: distribution(serverMs).p95,
        dbMs: distribution(dbMs).mean,
        slowest,
        firstError,
    };
}
