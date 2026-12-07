import type { DownloadOptions } from "@/build-time/contracts/downloads/contract";

const KEY = "luminary.downloads.chapterSizes";
/** Enough for every download a phone holds; the oldest go first. */
const KEPT = 200;

type Kept = { starts: number[]; sizes: DownloadOptions["sizes"] };

function load(): Record<string, Kept> {
    try {
        const raw = localStorage.getItem(KEY);
        return raw ? (JSON.parse(raw) as Record<string, Kept>) : {};
    } catch {
        return {};
    }
}

let kept: Record<string, Kept> | null = null;

/** The chapter sizes a read of this item's source gave, kept for when the source cannot be read (offline). */
export function rememberChapterSizes(parentId: string, options: DownloadOptions): void {
    kept ??= load();
    // Set last, so the newest is kept longest.
    const next = { ...kept };
    delete next[parentId];
    next[parentId] = { starts: options.chapters.map((c) => c.startTime), sizes: options.sizes };
    kept = next;
    const ids = Object.keys(kept);
    for (const id of ids.slice(0, Math.max(0, ids.length - KEPT))) delete kept[id];
    try {
        localStorage.setItem(KEY, JSON.stringify(kept));
    } catch {
        // A full or blocked store keeps them for this session only.
    }
}

/** The kept size of the chapter starting at `startTime`, for the selection with `key`; undefined when none was read. */
export function keptChapterBytes(
    parentId: string,
    key: string,
    startTime: number,
): { bytes: number; approximate: boolean } | undefined {
    kept ??= load();
    const item = kept[parentId];
    const sizes = item?.sizes[key];
    const index = item?.starts.indexOf(startTime) ?? -1;
    if (!sizes || index < 0 || sizes.chapterBytes[index] === undefined) return undefined;
    return { bytes: sizes.chapterBytes[index]!, approximate: sizes.approximate };
}

/** For tests: forget what was kept. */
export function clearChapterSizes(): void {
    kept = null;
}
