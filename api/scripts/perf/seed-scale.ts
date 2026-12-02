import * as fs from "fs";
import * as path from "path";
import * as dotenv from "dotenv";
import { computeFtsData, REDIRECT_FTS_FIELDS, USER_FTS_FIELDS } from "../../src/util/ftsIndexing";
import { FRESH_DB_SCHEMA_VERSION } from "../../src/db/schemaUpgrade/freshDbSchemaVersion";
import { WORDS } from "./lib/words";

dotenv.config({ path: path.resolve(__dirname, "../../.env") });

/**
 * Seed a throwaway database large and varied enough to test how the API, app and CMS scale.
 *
 * Unlike `seed-corpus.ts` (uniform documents for a controlled FTS series), this starts from
 * the API's own seeding documents, so groups, languages, ACLs and the anonymous mapping work
 * and the app runs against it, then adds generated data with the variety real traffic meets:
 * skewed tag sizes, partial translations, drafts/scheduled/expired content, long and short
 * texts, a recent-edit window for incremental sync, delete commands, redirects and users.
 */

type Args = {
    couchUrl: string;
    db: string;
    posts: number;
    tags: number;
    languages: number;
    users: number;
    redirects: number;
    years: number;
    recent: number;
    privateShare: number;
    draft: number;
    scheduled: number;
    expired: number;
    deleted: number;
    words: number;
    batch: number;
    writers: number;
    seed: number;
    recreate: boolean;
    noWait: boolean;
};

const DAY = 86_400_000;
const PUBLIC = "group-public-content";
const PRIVATE = "group-private-content";

let authHeader: string | undefined;
let base = "";

async function main() {
    const args = parseArgs();
    const url = new URL(args.couchUrl);
    if (url.username || url.password) {
        const credentials = `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`;
        authHeader = `Basic ${Buffer.from(credentials).toString("base64")}`;
        url.username = "";
        url.password = "";
    }
    const root = url.toString().replace(/\/+$/, "");
    base = `${root}/${encodeURIComponent(args.db)}`;

    if (!/perf|test|bench/i.test(args.db)) {
        throw new Error(
            `Refusing to seed "${args.db}": the name must contain "perf", "test" or "bench". ` +
                `This script only writes to a throwaway database.`,
        );
    }
    const exists = (await fetch(base, { headers: headers() })).ok;
    if (exists && !args.recreate) {
        throw new Error(
            `Database "${args.db}" already exists. Pass --recreate to drop and rebuild it.`,
        );
    }
    if (exists) {
        log(`Dropping ${args.db}…`);
        await request("DELETE", base);
    }
    log(`Creating ${args.db}…`);
    await request("PUT", base);

    const started = Date.now();
    const writer = new BulkWriter(args.batch, args.writers);

    log("Design docs, seeding docs and schema version…");
    const designDocs = readDir("../../src/db/designDocs");
    for (const doc of designDocs)
        await request("PUT", `${base}/${encodeURIComponent(doc._id)}`, doc);
    const seedDocs = readDir("../../src/db/seedingDocs");
    const now = Date.now();
    for (const doc of seedDocs) {
        doc.updatedTimeUtc = now;
        if (doc.type === "content") Object.assign(doc, fts(doc));
        if (doc.type === "user") doc.fts = computeFtsData(doc, USER_FTS_FIELDS)?.fts;
        if (doc.type === "redirect") doc.fts = computeFtsData(doc, REDIRECT_FTS_FIELDS)?.fts;
    }
    // Stamped as a fresh install, so the API skips the old upgrades; the few that still run
    // on start (v18+) touch only groups, users and redirects.
    seedDocs.push({ _id: "dbSchema", version: FRESH_DB_SCHEMA_VERSION, updatedTimeUtc: now });
    // The seed carries no anonymous mapping, so the app would get 403 on every query.
    seedDocs.push({
        _id: "autoGroupMappings-anonymous",
        type: "autoGroupMappings",
        memberOf: ["group-super-admins"],
        name: "Anonymous",
        groupIds: ["group-public-users"],
        conditions: [],
        updatedTimeUtc: now,
    });
    await writer.add(...seedDocs);

    const rand = mulberry32(args.seed);
    const languages = await languageDocs(seedDocs, args, writer, now);
    const tags = generateTags(args, rand);

    log(
        `Generating ${args.posts} posts × up to ${languages.length} languages, ${args.tags} tags, ` +
            `${args.users} users, ${args.redirects} redirects…`,
    );
    const slugs: string[] = [];
    const counts = { posts: 0, content: 0, deleteCmds: 0, drafts: 0, scheduled: 0, expired: 0 };

    for (let p = 0; p < args.posts; p++) {
        const postId = `scale-post-${p}`;
        const memberOf = [rand() < args.privateShare ? PRIVATE : PUBLIC];
        const postTags = pickTags(tags, rand);
        const updated = editTime(args, rand, now);
        const pinned = postTags.some((t) => t.pinned) ? 1 : 0;

        // The first language always exists; each further one is a partial translation.
        const langs = languages.filter((_, i) => i === 0 || rand() < 0.6 / i);

        if (rand() < args.deleted) {
            // Deleted since the client last synced: only the delete commands remain.
            await writer.add(deleteCmd(postId, "post", memberOf, updated));
            for (const [l, language] of langs.entries()) {
                await writer.add(
                    deleteCmd(`scale-content-${p}-${l}`, "post", memberOf, updated, language._id),
                );
            }
            counts.deleteCmds += 1 + langs.length;
            continue;
        }

        for (const tag of postTags) tag.taggedDocs.push(postId);
        await writer.add({
            _id: postId,
            type: "post",
            memberOf,
            tags: postTags.map((t) => t._id),
            postType: rand() < 0.9 ? "blog" : "page",
            publishDateVisible: true,
            updatedTimeUtc: updated,
        });
        counts.posts++;

        for (const [l, language] of langs.entries()) {
            const status = pickStatus(args, rand);
            const publishDate =
                status === "scheduled"
                    ? now + Math.ceil(rand() * 30) * DAY
                    : updated - Math.floor(rand() * 30 * DAY);
            const slug = `scale-${p}-${language.languageCode}`;
            const text = paragraphs(rand, textLength(args, rand));
            const doc: any = {
                _id: `scale-content-${p}-${l}`,
                type: "content",
                memberOf,
                language: language._id,
                status: status === "draft" ? "draft" : "published",
                slug,
                title: title(rand),
                summary: phrase(rand, 10 + Math.floor(rand() * 25)),
                author: `Author ${Math.floor(rand() * 200)}`,
                text,
                localisedImage: null,
                audio: null,
                publishDate,
                parentId: postId,
                parentType: "post",
                parentTags: postTags.map((t) => t._id),
                parentPostType: "blog",
                parentPublishDateVisible: true,
                parentPinned: pinned,
                availableTranslations: langs.map((x) => x._id),
                updatedTimeUtc: updated + l,
            };
            if (status === "expired") doc.expiryDate = now - Math.ceil(rand() * 60) * DAY;
            Object.assign(doc, fts(doc));
            await writer.add(doc);
            counts.content++;
            if (status === "draft") counts.drafts++;
            if (status === "scheduled") counts.scheduled++;
            if (status === "expired") counts.expired++;
            if (status !== "draft" && slugs.length < 100_000) slugs.push(slug);
        }
        if (p % 500 === 0) progress(`posts ${p}/${args.posts}`, writer);
    }

    // Tags last: their taggedDocs caches are only known once every post has picked its tags.
    for (const tag of tags) {
        await writer.add({
            _id: tag._id,
            type: "tag",
            memberOf: [PUBLIC],
            tagType: tag.tagType,
            pinned: tag.pinned,
            tags: [],
            publishDateVisible: false,
            taggedDocs: tag.taggedDocs,
            updatedTimeUtc: now - Math.floor(rand() * args.years * 365 * DAY),
        });
        for (const [l, language] of languages.entries()) {
            const doc: any = {
                _id: `${tag._id}-content-${l}`,
                type: "content",
                memberOf: [PUBLIC],
                language: language._id,
                status: "published",
                slug: `${tag._id}-${language.languageCode}`,
                title: title(rand),
                summary: phrase(rand, 12),
                author: "",
                text: "",
                localisedImage: null,
                audio: null,
                publishDate: now - 365 * DAY,
                parentId: tag._id,
                parentType: "tag",
                parentTagType: tag.tagType,
                parentTags: [],
                parentPinned: tag.pinned,
                parentPublishDateVisible: false,
                parentTaggedDocs: tag.taggedDocs,
                availableTranslations: languages.map((x) => x._id),
                updatedTimeUtc: now - Math.floor(rand() * 30 * DAY),
            };
            Object.assign(doc, fts(doc));
            await writer.add(doc);
            counts.content++;
        }
    }

    for (let r = 0; r < args.redirects && slugs.length; r++) {
        const doc: any = {
            _id: `scale-redirect-${r}`,
            type: "redirect",
            memberOf: [PUBLIC],
            redirectType: rand() < 0.5 ? "permanent" : "temporary",
            slug: `old-${phrase(rand, 2).replace(/ /g, "-")}-${r}`,
            toSlug: slugs[Math.floor(rand() * slugs.length)],
            updatedTimeUtc: editTime(args, rand, now),
        };
        doc.fts = computeFtsData(doc, REDIRECT_FTS_FIELDS)?.fts;
        await writer.add(doc);
    }

    for (let u = 0; u < args.users; u++) {
        const first = capitalize(WORDS[Math.floor(rand() * WORDS.length)]);
        const last = capitalize(WORDS[Math.floor(rand() * WORDS.length)]);
        const doc: any = {
            _id: `scale-user-${u}`,
            type: "user",
            memberOf: ["group-public-editors"],
            name: `${first} ${last}`,
            email: `${first}.${last}.${u}@users.test`.toLowerCase(),
            lastLogin: editTime(args, rand, now),
            updatedTimeUtc: editTime(args, rand, now),
        };
        doc.fts = computeFtsData(doc, USER_FTS_FIELDS)?.fts;
        await writer.add(doc);
    }

    await writer.flush();
    process.stdout.write("\n");
    log(
        `Wrote ${writer.written} docs in ${((Date.now() - started) / 1000).toFixed(0)} s: ` +
            `${counts.posts} posts, ${counts.content} content (${counts.drafts} draft, ` +
            `${counts.scheduled} scheduled, ${counts.expired} expired), ${tags.length} tags, ` +
            `${counts.deleteCmds} delete commands, ${args.redirects} redirects, ${args.users} users.`,
    );

    await buildIndexes(designDocs, args.noWait);

    const info: any = await (await fetch(base, { headers: headers() })).json();
    log(`Database file ${(info.sizes.file / 1e6).toFixed(0)} MB, ${info.doc_count} docs.`);
    log("");
    log("Point the stack at it:");
    log(`  cd api && DB_DATABASE=${args.db} PERF_TRACE=true npm run start:dev`);
    log(`  npm run perf:audit -- --db=${args.db}`);
}

/* ─────────────────────────────── generation ─────────────────────────────── */

type GenTag = { _id: string; tagType: string; pinned: number; taggedDocs: string[] };

function generateTags(args: Args, rand: () => number): GenTag[] {
    return Array.from({ length: args.tags }, (_, i) => {
        const tagType = i % 3 === 0 ? "category" : "topic";
        return {
            _id: `scale-tag-${i}`,
            tagType,
            pinned: tagType === "category" && rand() < 0.15 ? 1 : 0,
            taggedDocs: [],
        };
    });
}

/** One category and one to three topics, skewed so a few tags are huge — as hot tags are. */
function pickTags(tags: GenTag[], rand: () => number): GenTag[] {
    const categories = tags.filter((t) => t.tagType === "category");
    const topics = tags.filter((t) => t.tagType !== "category");
    const skewed = (list: GenTag[]) => list[Math.floor(list.length * rand() ** 2.5)];
    const picked = new Set<GenTag>();
    if (categories.length) picked.add(skewed(categories));
    const n = 1 + Math.floor(rand() * 3);
    for (let i = 0; i < n && topics.length; i++) picked.add(skewed(topics));
    return [...picked];
}

/** Most documents are old; `recent` of them were edited inside the last week, which incremental sync sees. */
function editTime(args: Args, rand: () => number, now: number): number {
    if (rand() < args.recent) return now - Math.floor(rand() * 7 * DAY);
    return now - 7 * DAY - Math.floor(rand() * args.years * 365 * DAY);
}

function pickStatus(args: Args, rand: () => number): string {
    const roll = rand();
    if (roll < args.draft) return "draft";
    if (roll < args.draft + args.scheduled) return "scheduled";
    if (roll < args.draft + args.scheduled + args.expired) return "expired";
    return "published";
}

/** Log-normal around `--words`: mostly medium articles, a long tail of very long ones. */
function textLength(args: Args, rand: () => number): number {
    const normal = Math.sqrt(-2 * Math.log(rand() || 1e-9)) * Math.cos(2 * Math.PI * rand());
    return Math.max(20, Math.min(6000, Math.round(args.words * Math.exp(0.8 * normal))));
}

function paragraphs(rand: () => number, words: number): string {
    const out: string[] = [];
    for (let left = words; left > 0;) {
        const n = Math.min(left, 40 + Math.floor(rand() * 80));
        out.push(`<p>${capitalize(phrase(rand, n))}.</p>`);
        left -= n;
    }
    return out.join("");
}

function phrase(rand: () => number, n: number): string {
    return Array.from({ length: n }, () => WORDS[Math.floor(rand() * WORDS.length)]).join(" ");
}

function title(rand: () => number): string {
    return capitalize(phrase(rand, 2 + Math.floor(rand() * 5)));
}

function capitalize(value: string): string {
    return value.charAt(0).toUpperCase() + value.slice(1);
}

function fts(doc: any) {
    const data = computeFtsData(doc);
    return data ? { fts: data.fts, ftsTokenCount: data.ftsTokenCount } : {};
}

function deleteCmd(
    docId: string,
    docType: string,
    memberOf: string[],
    time: number,
    language?: string,
) {
    return {
        _id: `scale-deleteCmd-${docId}`,
        type: "deleteCmd",
        docId,
        docType,
        deleteReason: "deleted",
        memberOf,
        ...(language ? { language } : {}),
        updatedTimeUtc: time,
    };
}

/** The seeded English and French, plus generated languages cloned from English. */
async function languageDocs(seedDocs: any[], args: Args, writer: BulkWriter, now: number) {
    const seeded = seedDocs.filter((d) => d.type === "language");
    const english = seeded.find((d) => d.default === 1) ?? seeded[0];
    const languages = [english, ...seeded.filter((d) => d !== english)];
    for (let i = languages.length; i < args.languages; i++) {
        const doc = {
            ...english,
            _id: `scale-lang-${i}`,
            languageCode: `x${i}`,
            name: `Scale language ${i}`,
            default: 0,
            updatedTimeUtc: now,
        };
        await writer.add(doc);
        languages.push(doc);
    }
    return languages.slice(0, Math.max(1, args.languages));
}

/* ─────────────────────────────── CouchDB I/O ─────────────────────────────── */

/** Batches docs into _bulk_docs calls with a few in flight, so generation and writing overlap. */
class BulkWriter {
    written = 0;
    private buffer: any[] = [];
    private inFlight = new Set<Promise<void>>();

    constructor(
        private readonly batch: number,
        private readonly writers: number,
    ) {}

    async add(...docs: any[]) {
        this.buffer.push(...docs);
        if (this.buffer.length >= this.batch) await this.send();
    }

    async flush() {
        if (this.buffer.length) await this.send();
        await Promise.all(this.inFlight);
    }

    private async send() {
        const docs = this.buffer;
        this.buffer = [];
        while (this.inFlight.size >= this.writers) await Promise.race(this.inFlight);
        const p = request("POST", `${base}/_bulk_docs`, { docs })
            .then(async (res) => {
                const results: any[] = await res.json();
                const failed = results.filter((r) => r.error);
                if (failed.length)
                    throw new Error(
                        `bulk write: ${failed.length} failed, e.g. ${JSON.stringify(failed[0])}`,
                    );
                this.written += docs.length;
            })
            .finally(() => this.inFlight.delete(p));
        this.inFlight.add(p);
    }
}

/**
 * Build every view now and wait for it: an API started on a half-built index reads partial
 * results, and the first request would otherwise pay the build. A view query blocks until its
 * index is current, but fetch gives up after five minutes, so progress is judged from `_info`.
 */
async function buildIndexes(designDocs: any[], noWait: boolean) {
    const pending = designDocs.filter((d) => Object.keys(d.views ?? {}).length);
    log(`Building ${pending.length} view indexes…`);
    const target = parseInt(
        (await (await fetch(base, { headers: headers() })).json()).update_seq,
        10,
    );
    const seqOf = async (id: string) => {
        const info: any = await (await fetch(`${base}/${id}/_info`, { headers: headers() })).json();
        return parseInt(info.view_index?.update_seq ?? "0", 10) || 0;
    };
    const build = async (ddoc: any) => {
        const view = encodeURIComponent(Object.keys(ddoc.views)[0]);
        while ((await seqOf(ddoc._id)) < target) {
            await fetch(`${base}/${ddoc._id}/_view/${view}?limit=1`, { headers: headers() }).catch(
                () => undefined,
            );
        }
    };
    if (noWait) {
        pending.forEach((ddoc) => void build(ddoc).catch(() => undefined));
        log("  not waiting (--no-wait); check each design doc's _info before measuring.");
        return;
    }

    const t0 = Date.now();
    let done = 0;
    const queue = [...pending];
    // CouchDB builds each design doc on its own indexer; a few at a time keeps the box usable.
    await Promise.all(
        Array.from({ length: 4 }, async () => {
            for (let ddoc = queue.shift(); ddoc; ddoc = queue.shift()) {
                await build(ddoc);
                done++;
                process.stdout.write(
                    `\r  ${done}/${pending.length} built (${((Date.now() - t0) / 1000).toFixed(0)} s)`.padEnd(
                        60,
                    ),
                );
            }
        }),
    );
    process.stdout.write("\n");
    log(`  indexes built in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}

function readDir(relative: string): any[] {
    const dir = path.resolve(__dirname, relative);
    return fs
        .readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
}

function headers(json = false): Record<string, string> {
    return {
        ...(json ? { "Content-Type": "application/json" } : {}),
        ...(authHeader ? { Authorization: authHeader } : {}),
    };
}

async function request(method: string, url: string, body?: unknown) {
    const res = await fetch(url, {
        method,
        headers: headers(!!body),
        body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok && res.status !== 412) {
        throw new Error(`${method} ${url} → ${res.status}: ${(await res.text()).slice(0, 200)}`);
    }
    return res;
}

function progress(label: string, writer: BulkWriter) {
    process.stdout.write(`\r  ${label}, ${writer.written} docs written`.padEnd(70));
}

function log(message: string) {
    console.log(message);
}

/** Seeded PRNG so a given set of flags always produces the same corpus. */
function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function parseArgs(): Args {
    const flags: Record<string, string | boolean> = {};
    for (const arg of process.argv.slice(2)) {
        if (!arg.startsWith("--")) continue;
        const [key, ...rest] = arg.slice(2).split("=");
        flags[key] = rest.length ? rest.join("=") : true;
    }
    const num = (key: string, fallback: number) => {
        const parsed = Number(flags[key]);
        return flags[key] !== undefined && Number.isFinite(parsed) ? parsed : fallback;
    };
    return {
        couchUrl: String(
            flags.couch ?? process.env.DB_CONNECTION_STRING ?? "http://localhost:5984",
        ).replace(/\/+$/, ""),
        db: String(flags.db ?? "luminary-perf-scale"),
        posts: num("posts", 20000),
        tags: num("tags", 300),
        languages: num("languages", 3),
        users: num("users", 2000),
        redirects: num("redirects", 1000),
        years: num("years", 5),
        recent: num("recent", 0.05),
        privateShare: num("private", 0.2),
        draft: num("draft", 0.05),
        scheduled: num("scheduled", 0.02),
        expired: num("expired", 0.03),
        deleted: num("deleted", 0.02),
        words: num("words", 400),
        batch: num("batch", 1000),
        writers: num("writers", 4),
        seed: num("seed", 1),
        recreate: flags.recreate === true || flags.recreate === "true",
        noWait: flags["no-wait"] === true,
    };
}

main().catch((err) => {
    console.error(`\n${err?.message ?? err}`);
    process.exit(1);
});
