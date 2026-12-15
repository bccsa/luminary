#!/usr/bin/env node
/**
 * Reload storm against a local app dev server: several headless browser clients keep
 * reloading, navigating, searching and occasionally starting from an empty profile, so the
 * API sees the sync, hybridQuery, /fts and socket reconnect bursts real clients cause.
 * A load generator, not a test: it prints API traffic stats while it runs and at the end.
 *
 *   cd app && VITE_API_URL=http://localhost:3000 npm run dev      # app on :4174
 *   cd playwright-tests && node stress/app-stress.mjs --clients=6 --duration=120
 *
 * Flags: --app=  --clients=  --duration= (s, 0 = until Ctrl+C)  --fresh= (0..1, share of
 * iterations from an empty profile)  --dwell= (ms after each action)  --terms=a,b,c
 * --headed  --allow-remote  --out=file.json
 */
import { chromium } from "@playwright/test";
import fs from "node:fs";

const flags = Object.fromEntries(
    process.argv.slice(2).map((arg) => {
        const [key, ...rest] = arg.replace(/^--/, "").split("=");
        return [key, rest.length ? rest.join("=") : true];
    }),
);

const APP = String(flags.app ?? "http://localhost:4174").replace(/\/+$/, "");
const CLIENTS = Number(flags.clients ?? 4);
const DURATION_MS = Number(flags.duration ?? 60) * 1000;
const FRESH = Number(flags.fresh ?? 0.2);
const DWELL_MS = Number(flags.dwell ?? 1500);
const ALLOW_REMOTE = !!flags["allow-remote"];
const seedTerms = String(flags.terms ?? "love,faith,prayer,hope,church")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

const API_PATHS = ["/query", "/fts", "/changerequest", "/protected", "/sidecar", "/storage"];
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const stats = {
    started: Date.now(),
    actions: new Map(),
    api: new Map(),
    aborted: 0,
    failed: new Map(),
    sockets: 0,
    pageErrors: new Map(),
};
const links = new Set(["/", "/explore", "/search"]);
const terms = new Set(seedTerms);
let stopping = false;
let windowRequests = 0;

function bump(map, key, by = 1) {
    map.set(key, (map.get(key) ?? 0) + by);
}

function pick(items) {
    const list = [...items];
    return list[Math.floor(Math.random() * list.length)];
}

const APP_ORIGIN = new URL(APP).origin;

function isApi(url) {
    if (url.origin === APP_ORIGIN) return false;
    return API_PATHS.some((p) => url.pathname === p || url.pathname.startsWith(p + "/"));
}

/** One label per request shape, so sync columns and hybrid queries are told apart. */
function label(request, url) {
    if (url.pathname !== "/query") return `${request.method()} ${url.pathname}`;
    try {
        const body = JSON.parse(request.postData() ?? "{}");
        const what = body.use_index ?? body.selector?.type ?? "?";
        return `query ${body.identifier ?? "-"} ${what}${body.cms ? " (cms)" : ""}`;
    } catch {
        return "query ?";
    }
}

function record(key, ms, status, serverMs) {
    let row = stats.api.get(key);
    if (!row) stats.api.set(key, (row = { ms: [], server: [], errors: 0, statuses: new Map() }));
    row.ms.push(ms);
    if (serverMs !== undefined) row.server.push(serverMs);
    if (status >= 400 || status === 0) row.errors++;
    bump(row.statuses, status);
    windowRequests++;
}

function wire(page) {
    page.on("request", (request) => {
        const url = new URL(request.url());
        if (!isApi(url) && !url.pathname.startsWith("/socket.io")) return;
        if (!ALLOW_REMOTE && !LOCAL_HOSTS.has(url.hostname)) {
            console.error(
                `\nThe app is calling a non-local API (${url.origin}). Start it against the local API:\n` +
                    `  VITE_API_URL=http://localhost:3000 npm run dev\n` +
                    `or pass --allow-remote if you really mean to load that server.`,
            );
            process.exit(2);
        }
    });
    page.on("requestfinished", async (request) => {
        const url = new URL(request.url());
        if (!isApi(url) || request.method() === "OPTIONS") return;
        const response = await request.response().catch(() => null);
        const timing = request.timing();
        const ms = timing.responseEnd > 0 ? timing.responseEnd : NaN;
        let serverMs;
        const trace = response?.headers()["x-perf-trace"];
        if (trace) {
            try {
                serverMs = JSON.parse(trace).t;
            } catch {
                /* tracing off or header malformed */
            }
        }
        record(label(request, url), ms, response?.status() ?? 0, serverMs);
    });
    page.on("requestfailed", (request) => {
        const url = new URL(request.url());
        if (!isApi(url)) return;
        const reason = request.failure()?.errorText ?? "unknown";
        // A reload cancels whatever the page had in flight: expected, and part of the storm.
        if (reason.includes("ABORTED") || reason.includes("cancelled")) stats.aborted++;
        else bump(stats.failed, `${label(request, url)}: ${reason}`);
    });
    page.on("websocket", () => stats.sockets++);
    page.on("pageerror", (error) => bump(stats.pageErrors, error.message.slice(0, 160)));
}

async function harvest(page) {
    const found = await page
        .evaluate(() => ({
            hrefs: [...document.querySelectorAll('a[href^="/"]')].map((a) =>
                a.getAttribute("href"),
            ),
            words: [...document.querySelectorAll("h1,h2,h3")]
                .flatMap((h) => (h.textContent ?? "").split(/\s+/))
                .filter((w) => /^[\p{L}]{4,}$/u.test(w)),
        }))
        .catch(() => ({ hrefs: [], words: [] }));
    for (const href of found.hrefs) if (links.size < 500 && href) links.add(href.split("#")[0]);
    for (const word of found.words) if (terms.size < 200) terms.add(word.toLowerCase());
}

async function settle(page) {
    await page.waitForTimeout(DWELL_MS * (0.5 + Math.random()));
}

const ACTIONS = [
    ["reload", 30, (page) => page.reload({ waitUntil: "domcontentloaded" })],
    ["goto", 20, (page) => page.goto(APP + pick(links), { waitUntil: "domcontentloaded" })],
    [
        "spa-click",
        30,
        async (page) => {
            const href = pick(links);
            const clicked = await page
                .evaluate((h) => {
                    const a = document.querySelector(`a[href="${CSS.escape(h)}"]`);
                    if (!a) return false;
                    a.click();
                    return true;
                }, href)
                .catch(() => false);
            if (!clicked) await page.goto(APP + href, { waitUntil: "domcontentloaded" });
        },
    ],
    [
        "search",
        20,
        (page) =>
            page.goto(`${APP}/search?q=${encodeURIComponent(pick(terms))}`, {
                waitUntil: "domcontentloaded",
            }),
    ],
];
const WEIGHT = ACTIONS.reduce((sum, [, w]) => sum + w, 0);

function chooseAction() {
    let roll = Math.random() * WEIGHT;
    for (const action of ACTIONS) if ((roll -= action[1]) < 0) return action;
    return ACTIONS[0];
}

async function client(browser) {
    let context;
    let page;
    const fresh = async () => {
        await context?.close().catch(() => {});
        context = await browser.newContext();
        page = await context.newPage();
        wire(page);
        await page.goto(APP + "/", { waitUntil: "domcontentloaded" });
    };

    await fresh();
    bump(stats.actions, "fresh");
    while (!stopping) {
        try {
            if (Math.random() < FRESH) {
                await fresh();
                bump(stats.actions, "fresh");
            } else {
                const [name, , run] = chooseAction();
                await run(page);
                bump(stats.actions, name);
            }
            await settle(page);
            await harvest(page);
        } catch (error) {
            bump(stats.actions, "action-error");
            if (stopping) break;
            if (page.isClosed()) await fresh().catch(() => {});
        }
    }
    await context?.close().catch(() => {});
}

function quantile(values, q) {
    const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
    if (!sorted.length) return NaN;
    return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

function fmt(n) {
    return Number.isFinite(n) ? String(Math.round(n)) : "-";
}

function summaryRows() {
    return [...stats.api.entries()]
        .map(([key, row]) => ({
            request: key,
            count: row.ms.length,
            p50: quantile(row.ms, 0.5),
            p95: quantile(row.ms, 0.95),
            max: quantile(row.ms, 1),
            serverP95: quantile(row.server, 0.95),
            errors: row.errors,
            statuses: Object.fromEntries(row.statuses),
        }))
        .sort((a, b) => b.count - a.count);
}

function printSummary(final) {
    const elapsed = (Date.now() - stats.started) / 1000;
    const rows = summaryRows();
    const total = rows.reduce((n, row) => n + row.count, 0);
    const errors = rows.reduce((n, row) => n + row.errors, 0);
    const actions = [...stats.actions].map(([k, v]) => `${k} ${v}`).join(", ");
    console.log(
        `\n[${elapsed.toFixed(0)}s] ${total} API requests (${(total / elapsed).toFixed(1)}/s overall, ` +
            `${(windowRequests / 5).toFixed(1)}/s now), ${errors} errors, ${stats.aborted} aborted by reloads, ` +
            `${stats.sockets} socket connects\n  actions: ${actions}`,
    );
    windowRequests = 0;
    const width = Math.max(20, ...rows.map((row) => row.request.length));
    console.log(`  ${"request".padEnd(width)}  count    p50    p95    max  srv p95  errors`);
    for (const row of final ? rows : rows.slice(0, 12)) {
        console.log(
            `  ${row.request.padEnd(width)} ${String(row.count).padStart(6)} ${fmt(row.p50).padStart(6)} ` +
                `${fmt(row.p95).padStart(6)} ${fmt(row.max).padStart(6)} ${fmt(row.serverP95).padStart(8)} ` +
                `${String(row.errors).padStart(7)}`,
        );
    }
    if (final) {
        for (const [reason, n] of stats.failed) console.log(`  failed ×${n}: ${reason}`);
        for (const [message, n] of stats.pageErrors) console.log(`  page error ×${n}: ${message}`);
    }
}

async function main() {
    const probe = await fetch(APP).catch((error) => error);
    if (probe instanceof Error) {
        console.error(`App not reachable at ${APP}: ${probe.message}`);
        process.exit(1);
    }

    console.log(
        `Reload storm: ${CLIENTS} clients → ${APP}, ${DURATION_MS ? DURATION_MS / 1000 + "s" : "until Ctrl+C"}, ` +
            `fresh-profile share ${FRESH}, dwell ~${DWELL_MS} ms`,
    );

    const browser = await chromium.launch({ headless: !flags.headed });
    const ticker = setInterval(() => printSummary(false), 5000);
    const stop = () => {
        if (stopping) process.exit(130);
        stopping = true;
        clearInterval(ticker);
        console.log("\nStopping… (Ctrl+C again to force)");
    };
    process.on("SIGINT", stop);
    if (DURATION_MS) setTimeout(stop, DURATION_MS);

    await Promise.all(Array.from({ length: CLIENTS }, () => client(browser)));
    clearInterval(ticker);
    await browser.close();

    printSummary(true);
    if (flags.out) {
        fs.writeFileSync(
            String(flags.out),
            JSON.stringify(
                {
                    app: APP,
                    clients: CLIENTS,
                    seconds: (Date.now() - stats.started) / 1000,
                    actions: Object.fromEntries(stats.actions),
                    aborted: stats.aborted,
                    sockets: stats.sockets,
                    failed: Object.fromEntries(stats.failed),
                    pageErrors: Object.fromEntries(stats.pageErrors),
                    requests: summaryRows(),
                },
                null,
                2,
            ),
        );
        console.log(`\nWrote ${flags.out}`);
    }
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
