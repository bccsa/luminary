import * as dotenv from "dotenv";
import * as path from "path";
import { LOAD_SCENARIOS } from "../suites/load";

dotenv.config({ path: path.resolve(__dirname, "../../../.env") });

export type PerfConfig = {
    /** Skip direct CouchDB access when measuring a remote API. */
    apiOnly?: boolean;
    /** Base URL of the running API. */
    baseUrl: string;
    /** CouchDB root URL (with credentials) and database name, for direct `_explain` / index reads. */
    couchUrl: string;
    couchDb: string;
    /** Optional bearer token + provider id. Without these the audit runs as the anonymous identity. */
    token?: string;
    providerId?: string;
    /**
     * Search terms for the `/fts` entries. Unset, they are picked from whatever titles discovery
     * happens to sample, which differs per corpus — pin them to compare runs against each other.
     */
    ftsTerm?: string;
    ftsRareTerm?: string;
    /** Repetitions per catalogue entry in the latency suite. */
    samples: number;
    /** Discarded warm-up repetitions before sampling (CouchDB view/index warm-up). */
    warmup: number;
    /** Concurrency levels for the load suite. */
    concurrency: number[];
    /** Requests issued per concurrency level. */
    concurrencyRequests: number;
    /** Load suite: scenarios to replay, and client bursts per concurrency level. */
    loadScenarios: string[];
    loadSessions: number;
    /** When set, each load level runs this long instead of a fixed number of bursts. */
    loadSeconds?: number;
    /** Directory the JSON + Markdown reports are written to. */
    outDir: string;
    /** Suites to run. */
    suites: string[];
    apiVersion: string;
};

const ALL_SUITES = ["indexes", "explain", "latency", "fts", "concurrency", "load", "socket"];

export function loadConfig(argv: string[]): PerfConfig {
    const flags = parseFlags(argv);

    const couchUrl = (flags.couch ?? process.env.DB_CONNECTION_STRING ?? "http://localhost:5984")
        .toString()
        .replace(/\/+$/, "");

    const apiOnly = flags["api-only"] === true || flags["api-only"] === "true";
    const requested = flags.suites
        ? String(flags.suites)
              .split(",")
              .map((s) => s.trim())
        : apiOnly
          ? ["latency", "fts", "socket"]
          : ALL_SUITES;
    const unknown = requested.filter((s) => !ALL_SUITES.includes(s));
    if (unknown.length) {
        throw new Error(`Unknown suite(s): ${unknown.join(", ")}. Known: ${ALL_SUITES.join(", ")}`);
    }
    const loadScenarios = flags.scenarios
        ? String(flags.scenarios)
              .split(",")
              .map((s) => s.trim())
        : LOAD_SCENARIOS;
    const unknownScenarios = loadScenarios.filter((s) => !LOAD_SCENARIOS.includes(s));
    if (unknownScenarios.length) {
        throw new Error(
            `Unknown scenario(s): ${unknownScenarios.join(", ")}. Known: ${LOAD_SCENARIOS.join(", ")}`,
        );
    }
    if (apiOnly && requested.some((suite) => suite === "indexes" || suite === "explain")) {
        throw new Error("--api-only cannot run indexes or explain without the target CouchDB.");
    }

    return {
        apiOnly,
        baseUrl: (
            flags.url ??
            process.env.PERF_BASE_URL ??
            `http://localhost:${process.env.PORT ?? 3000}`
        )
            .toString()
            .replace(/\/+$/, ""),
        couchUrl,
        couchDb: (
            flags.db ??
            process.env.PERF_DB ??
            process.env.DB_DATABASE ??
            "luminary"
        ).toString(),
        token: (flags.token ?? process.env.PERF_AUTH_TOKEN) as string | undefined,
        providerId: (flags.provider ?? process.env.PERF_AUTH_PROVIDER_ID) as string | undefined,
        ftsTerm: (flags["fts-term"] ?? process.env.PERF_FTS_TERM) as string | undefined,
        ftsRareTerm: (flags["fts-rare-term"] ?? process.env.PERF_FTS_RARE_TERM) as
            string | undefined,
        samples: num(flags.samples, 15),
        warmup: num(flags.warmup, 3),
        concurrency: flags.concurrency
            ? String(flags.concurrency)
                  .split(",")
                  .map((n) => parseInt(n, 10))
            : [1, 5, 25, 50],
        concurrencyRequests: num(flags.requests, 100),
        loadScenarios,
        loadSessions: num(flags.sessions, 25),
        loadSeconds: flags["load-seconds"] ? num(flags["load-seconds"], 0) || undefined : undefined,
        outDir: (flags.out ?? path.resolve(__dirname, "../../../perf-reports")).toString(),
        suites: requested,
        apiVersion: (flags.apiVersion ?? "0.0.0").toString(),
    };
}

export { ALL_SUITES };

function num(value: unknown, fallback: number): number {
    const parsed = parseInt(String(value ?? ""), 10);
    return Number.isFinite(parsed) ? parsed : fallback;
}

function parseFlags(argv: string[]): Record<string, string | boolean> {
    const flags: Record<string, string | boolean> = {};
    for (const arg of argv) {
        if (!arg.startsWith("--")) continue;
        const [key, ...rest] = arg.slice(2).split("=");
        flags[key] = rest.length ? rest.join("=") : true;
    }
    return flags;
}
