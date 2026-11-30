import { createHash } from "crypto";
import { UserActivityDto } from "../../../src/dto/UserActivityDto";
import { UserActivityColor, UserActivityType } from "../../../src/enums";
import { userActivityDocumentId } from "../../../src/userData/activityIdentity";

/** Deterministic PRNG (mulberry32) so every run produces the same dataset for a given seed. */
export function prng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export type DatasetOptions = {
    seed: number;
    owners: number;
    activitiesPerOwner: number;
    /** Posts per owner's library; smaller values give more overlap between activity types. */
    posts: number;
    /** Highlight quote length range in characters. */
    minQuote: number;
    maxQuote: number;
};

export type Dataset = {
    owners: string[];
    /** Activity docs per owner, in the shape UserChangeRequestService hands to upsert(). */
    activities: UserActivityDto[][];
    totalActivities: number;
};

const COLORS = Object.values(UserActivityColor);
const WORDS =
    "grace peace faith hope love joy light word truth life spirit kingdom mercy glory power wisdom".split(
        " ",
    );

/** HMAC-sized owner key (64 hex chars), matching auth/ownerKey.ts output. */
export function ownerId(i: number): string {
    return createHash("sha256").update(`owner-${i}`).digest("hex");
}

function quote(rand: () => number, min: number, max: number): string {
    const target = min + Math.floor(rand() * (max - min + 1));
    let s = "";
    while (s.length < target) s += WORDS[Math.floor(rand() * WORDS.length)] + " ";
    return s.slice(0, target);
}

/**
 * Build one activity. Mix is roughly 50% viewed, 25% liked, 25% highlighted;
 * ~5% are removal tombstones, matching what clients queue in practice.
 */
export function makeActivity(
    rand: () => number,
    opts: DatasetOptions,
    activityTimeUtc: number,
): UserActivityDto {
    const roll = rand();
    const parentId = `post-${Math.floor(rand() * opts.posts)}`;
    const deleted = rand() < 0.05 ? true : undefined;
    if (roll < 0.75) {
        const type = roll < 0.5 ? UserActivityType.Viewed : UserActivityType.Liked;
        const doc: any = {
            _id: userActivityDocumentId({ type, parentId }),
            type,
            parentId,
            activityTimeUtc,
        };
        if (deleted) doc.deleted = true;
        return doc;
    }
    const contentId = `${parentId}-eng`;
    const start = Math.floor(rand() * 20000);
    const end = start + 1 + Math.floor(rand() * 400);
    const range: any = { start, end };
    if (!deleted) {
        range.color = COLORS[Math.floor(rand() * COLORS.length)];
        range.text = quote(rand, opts.minQuote, opts.maxQuote);
    }
    const doc: any = {
        _id: userActivityDocumentId({
            type: UserActivityType.Highlighted,
            parentId,
            contentId,
            range,
        }),
        type: UserActivityType.Highlighted,
        parentId,
        contentId,
        range,
        activityTimeUtc,
    };
    if (deleted) doc.deleted = true;
    return doc;
}

/** Generate owners and their activity streams. Duplicate ids within an owner are dropped. */
export function generateDataset(opts: DatasetOptions): Dataset {
    const rand = prng(opts.seed);
    const owners: string[] = [];
    const activities: UserActivityDto[][] = [];
    let total = 0;
    const baseTime = 1_700_000_000_000;
    for (let o = 0; o < opts.owners; o++) {
        owners.push(ownerId(o));
        const seen = new Set<string>();
        const list: UserActivityDto[] = [];
        for (let i = 0; i < opts.activitiesPerOwner; i++) {
            const doc = makeActivity(rand, opts, baseTime + i * 1000);
            if (seen.has(doc._id)) continue;
            seen.add(doc._id);
            list.push(doc);
        }
        activities.push(list);
        total += list.length;
    }
    return { owners, activities, totalActivities: total };
}

/** Same identity, newer time and changed payload, so the write path must replace it. */
export function newerVersion(doc: UserActivityDto, rand: () => number): UserActivityDto {
    const next: any = { ...doc, activityTimeUtc: doc.activityTimeUtc + 500 };
    if (next.type === UserActivityType.Highlighted && next.range.color) {
        next.range = {
            ...next.range,
            color: COLORS[(COLORS.indexOf(next.range.color) + 1) % COLORS.length],
        };
    } else if (next.deleted) {
        delete next.deleted;
    } else if (rand() < 0.5) {
        next.deleted = true;
        if (next.range) next.range = { start: next.range.start, end: next.range.end };
    } else {
        next.activityTimeUtc += 1;
    }
    return next;
}

/** Older time than the stored copy, so the service must answer stale without writing. */
export function olderVersion(doc: UserActivityDto): UserActivityDto {
    return { ...doc, activityTimeUtc: doc.activityTimeUtc - 10_000 } as UserActivityDto;
}

/** CLI: print a summary or dump the dataset as NDJSON. */
if (require.main === module) {
    const arg = (name: string, def: number) => {
        const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
        return hit ? Number(hit.split("=")[1]) : def;
    };
    const opts: DatasetOptions = {
        seed: arg("seed", 42),
        owners: arg("owners", 100),
        activitiesPerOwner: arg("per-owner", 100),
        posts: arg("posts", 500),
        minQuote: arg("min-quote", 20),
        maxQuote: arg("max-quote", 600),
    };
    const ds = generateDataset(opts);
    if (process.argv.includes("--ndjson")) {
        ds.activities.forEach((list, i) =>
            list.forEach((doc) =>
                process.stdout.write(JSON.stringify({ owner: ds.owners[i], doc }) + "\n"),
            ),
        );
    } else {
        const byType: Record<string, number> = {};
        ds.activities.flat().forEach((d) => (byType[d.type] = (byType[d.type] ?? 0) + 1));
        console.log({ ...opts, totalActivities: ds.totalActivities, byType });
    }
}
