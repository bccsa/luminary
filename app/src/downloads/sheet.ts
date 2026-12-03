import { DocType, type ContentDto } from "luminary-shared";
import { findPreferredTrack } from "@luminary-media-converter/player-core";
import type {
    DownloadChapter,
    DownloadEntry,
    DownloadOptions,
    DownloadProgress,
    DownloadRemoveResult,
    DownloadSelection,
    DownloadSheetAction,
    DownloadSheetModel,
    DownloadSource,
    DownloadsEngine,
    DownloadVolume,
} from "@/build-time/contracts/downloads/contract";
import { hasDownloadableMedia, isStandIn, snapshotFor, storedGroups } from "./content";
import type { DownloadsDeps } from "./deps";
import { chapterState, displayedStatus, doneUnitIds, storedBytes } from "./entries";
import { checkFailed, isUnreadable, type Lifecycle } from "./lifecycle";
import type { DownloadsPlayerHooks } from "./player";
import { selectionKey } from "./selection";
import { keptChapterBytes, rememberChapterSizes } from "./chapterSizes";
import { rememberHasVideo } from "@/media-player/videoParents";
import type { DownloadsState } from "./state";
import { notificationTexts, playingRemoveTexts, sheetTexts } from "./texts";

export type SheetContext = {
    engine: DownloadsEngine;
    deps: DownloadsDeps;
    state: DownloadsState;
    lifecycle: Lifecycle;
    player: DownloadsPlayerHooks;
    /** Tells the viewer something, in the app's words for `key`. */
    tell(key: string, state?: "info" | "error"): void;
    /** What the sheet's manage row and "Free up space" do; pause and resume resolve false when they fail. */
    actions: {
        pause(downloadId: string): Promise<boolean>;
        resume(downloadId: string, options: { meteredConsent: boolean }): Promise<boolean>;
        move(downloadId: string, volumeId: string): Promise<boolean>;
        remove(
            downloadIds: string[],
            options?: { stopPlaying?: boolean },
        ): Promise<DownloadRemoveResult[]>;
        cleanUp(): Promise<number>;
    };
};

type OpenSheet = {
    sheetId: string;
    content: ContentDto;
    context: "player" | "downloads";
    chapter?: number;
    phase: DownloadSheetModel["phase"];
    message?: string;
    selection: DownloadSelection;
    /** What plays, for the preselection of a new download. */
    hint: Partial<DownloadSelection>;
    options?: DownloadOptions;
    source?: DownloadSource;
    /** The last whole percent sent, so a progress tick resends the model only when the row changes. */
    sentPercent?: number;
};

export type SheetOptions = {
    context: "player" | "downloads";
    chapter?: number;
    selection?: Partial<DownloadSelection>;
};

export type SheetController = {
    open(content: ContentDto, options: SheetOptions): Promise<void>;
    /** Reads what the sheet will show for `content` ahead of time, so it opens ready. */
    warm(content: ContentDto): void;
    handle(action: DownloadSheetAction & { sheetId: string }): Promise<void>;
    /** The download or the device changed: an open sheet is sent again. */
    refresh(): void;
    progressChanged(progress: DownloadProgress): void;
    /** A move's copy got further: the open sheet of that download is sent again when its percent changes. */
    moveProgressChanged(downloadId: string): void;
};

export const UPDATED_WHILE_PLAYING = "downloads.notice.updated_while_playing";
/** What the viewer is told when an action of the sheet, or the same action on the Downloads page, failed. */
export const ACTION_FAILED = "downloads.sheet.action_failed";
/** What the viewer is told when a download it removed is kept because it is playing. */
export const KEPT_PLAYING = "downloads.notice.kept_playing";
/** What the viewer is told when the engine could not read the source. */
export const UNREADABLE = "downloads.notice.unreadable";

/** The whole percent the manage row shows: the move's while one runs, else the download's. */
function shownPercent(model: DownloadSheetModel): number {
    const download = model.download;
    return Math.floor((download?.move?.progress ?? download?.progress ?? 0) * 100);
}

/** A new download's id: random, so a deleted and re-added item never meets its old key. */
export function newDownloadId(): string {
    return crypto.randomUUID().replace(/-/g, "");
}

const reclaimable = (volume: DownloadVolume | undefined) =>
    volume
        ? volume.reclaimable.orphans +
          volume.reclaimable.staging +
          volume.reclaimable.unreferenced +
          volume.reclaimable.expired
        : 0;

/** The hint where the options offer it, else the first offered choice at each step. */
export function preselect(
    options: DownloadOptions,
    hint: Partial<DownloadSelection>,
): DownloadSelection {
    const languages = options.languages.map((l) => l.id);
    const kinds = hint.kind && options.kinds.includes(hint.kind) ? [hint.kind] : [];
    const candidates: DownloadSelection[] = [];
    for (const kind of [...kinds, ...options.kinds]) {
        const orderedLanguages = [
            ...(hint.audioLanguage && languages.includes(hint.audioLanguage)
                ? [hint.audioLanguage]
                : []),
            ...languages,
        ];
        for (const audioLanguage of orderedLanguages) {
            if (kind === "audio") {
                const qualities = [
                    ...options.audioQualities.filter((q) => q.id === hint.audioQualityId),
                    ...options.audioQualities,
                ];
                if (!qualities.length) candidates.push({ kind, audioLanguage });
                for (const quality of qualities) {
                    candidates.push({ kind, audioQualityId: quality.id, audioLanguage });
                }
                continue;
            }
            const angles = [
                ...options.angles.filter((a) => a.id === hint.angleId),
                ...options.angles,
            ];
            for (const angle of angles) {
                const qualities = options.qualities[angle.id] ?? [];
                const ordered = [...qualities.filter((q) => q.id === hint.qualityId), ...qualities];
                for (const quality of ordered) {
                    candidates.push({
                        kind,
                        angleId: angle.id,
                        qualityId: quality.id,
                        audioLanguage,
                    });
                }
            }
        }
    }
    return (
        candidates.find((c) => options.sizes[selectionKey(c)]) ??
        candidates[0] ?? { kind: "audio", audioLanguage: languages[0] ?? "" }
    );
}

/** The preselection while the options are on their way: the hint as it stands. */
function hintedSelection(hint: Partial<DownloadSelection>): DownloadSelection {
    const kind = hint.kind ?? "video";
    return {
        kind,
        ...(kind === "video" && hint.angleId ? { angleId: hint.angleId } : {}),
        ...(kind === "video" && hint.qualityId ? { qualityId: hint.qualityId } : {}),
        ...(kind === "audio" && hint.audioQualityId ? { audioQualityId: hint.audioQualityId } : {}),
        audioLanguage: hint.audioLanguage ?? "",
    };
}

/** The chapter of the download that matches the sheet's `index`th chapter. */
function matchChapter(
    entry: DownloadEntry,
    chapter: { startTime: number },
    index: number,
    count: number,
): DownloadChapter | undefined {
    if (entry.chapters.length === count) return entry.chapters[index];
    return entry.chapters.find((c) => c.startTime === chapter.startTime);
}

/**
 * The options of a download whose content cannot be reached, built from what it holds, so it can still be managed.
 * Chapters it never planned can be listed but not added; their sizes are the last read's, kept for this.
 */
function optionsFromEntry(entry: DownloadEntry): DownloadOptions {
    const sel = entry.selection;
    let approximate = false;
    const chapterBytes = entry.chapters.map((c) => {
        const units = entry.units.filter((u) => c.unitIds.includes(u.unitId));
        if (units.length) return units.reduce((s, u) => s + u.bytes, 0);
        const kept = keptChapterBytes(entry.parentId, selectionKey(sel), c.startTime);
        if (kept?.approximate) approximate = true;
        return kept?.bytes ?? 0;
    });
    return {
        kinds: [sel.kind],
        angles: sel.angleId ? [{ id: sel.angleId, label: sel.angleId }] : [],
        qualities:
            sel.angleId && sel.qualityId
                ? { [sel.angleId]: [{ id: sel.qualityId, label: sel.qualityId }] }
                : {},
        audioQualities: sel.audioQualityId
            ? [{ id: sel.audioQualityId, label: sel.audioQualityId }]
            : [],
        languages: [{ id: sel.audioLanguage, label: sel.audioLanguage }],
        chapters: entry.chapters.map(({ title, startTime, endTime }) => ({
            title,
            startTime,
            endTime,
        })),
        sizes: { [selectionKey(sel)]: { chapterBytes, approximate } },
        itemBytes: entry.item.bytes,
    };
}

export function createSheetController(ctx: SheetContext): SheetController {
    const { engine, deps, state, lifecycle, player } = ctx;
    let current: OpenSheet | null = null;

    type Read = { source: DownloadSource; options: DownloadOptions };
    /** What the sheet read, or is reading, per item and the selection its download holds; the newest last. */
    const reads = new Map<string, { work: Promise<Read>; done?: Read; at: number }>();
    const READS_KEPT = 8;
    /** A read this old is read again: the source may have changed since. */
    const READ_REUSE_MS = 10 * 60_000;
    const readKey = (content: ContentDto) =>
        JSON.stringify([
            content._id,
            state.byParent.value.get(content.parentId)?.selection ?? null,
        ]);
    function read(content: ContentDto): { work: Promise<Read>; done?: Read } {
        const key = readKey(content);
        const kept = reads.get(key);
        if (kept && Date.now() - kept.at < READ_REUSE_MS) return kept;
        reads.delete(key);
        const held: { work: Promise<Read>; done?: Read; at: number } = {
            at: Date.now(),
            work: (async () => {
                if (!hasDownloadableMedia(content)) throw new Error("nothing to download");
                const source = await deps.resolveSource(content);
                if (!source) throw new Error("no source");
                const options = await engine.options(
                    source,
                    state.byParent.value.get(content.parentId)?.selection,
                );
                rememberHasVideo(content.parentId, options.kinds.includes("video"));
                rememberChapterSizes(content.parentId, options);
                return { source, options };
            })(),
        };
        held.work.then(
            (value) => (held.done = value),
            () => {
                // A failed read is asked again next time.
                if (reads.get(key) === held) reads.delete(key);
            },
        );
        reads.set(key, held);
        while (reads.size > READS_KEPT) reads.delete(reads.keys().next().value!);
        return held;
    }

    const entryOf = (sheet: OpenSheet) => state.byParent.value.get(sheet.content.parentId);

    function volumeFor(
        entry: DownloadEntry | undefined,
        chosenId?: string,
    ): DownloadVolume | undefined {
        const volumes = state.storage.value?.volumes ?? [];
        if (entry) return volumes.find((v) => v.id === entry.volumeId);
        const chosen = volumes.find((v) => v.id === chosenId);
        if (chosen?.mounted) return chosen;
        const preferred = volumes.find((v) => v.id === state.storage.value?.preferredVolumeId);
        return preferred?.mounted ? preferred : volumes.find((v) => v.id === "internal");
    }

    /** The option language the app's language names, so the language step can start on it. */
    function appLanguageIn(languages: { id: string }[]): string {
        const app = deps.languageKey();
        return (
            findPreferredTrack(
                languages.map((l) => ({ id: l.id, lang: l.id })),
                app,
            ) ?? ""
        );
    }

    /** Mounted volumes a new download may go to; only where the platform keeps downloads on a card. */
    function volumeChoices(): DownloadSheetModel["volumes"] {
        if (!engine.capabilities.volumes) return [];
        return (state.storage.value?.volumes ?? [])
            .filter((v) => v.mounted)
            .map((v) => ({ id: v.id, kind: v.kind, freeBytes: v.freeBytes }));
    }

    /** The sheet's words; the Remove question of a download that plays says that removing it stops playback. */
    function presentTexts(sheet: OpenSheet) {
        const translator = deps.translator();
        const texts = sheetTexts(translator);
        const plays = player.heard.value;
        const entry = entryOf(sheet);
        if (!entry || !plays?.playbackId || plays.downloadId !== entry.downloadId) return texts;
        return { ...texts, ...playingRemoveTexts(translator) };
    }

    function model(sheet: OpenSheet): DownloadSheetModel {
        const entry = entryOf(sheet);
        const options = sheet.phase === "ready" ? sheet.options : undefined;
        const done = entry ? doneUnitIds(entry) : new Set<string>();
        const count = options?.chapters.length ?? 0;
        const volume = volumeFor(entry);
        const now = player.heard.value;
        const parentId = sheet.content.parentId;
        const progress = entry ? state.progress.value.get(entry.downloadId) : undefined;
        return {
            kinds: options?.kinds ?? [],
            angles: options?.angles ?? [],
            qualities: options?.qualities ?? {},
            audioQualities: options?.audioQualities ?? [],
            languages: options?.languages ?? [],
            sizes: options?.sizes ?? {},
            itemBytes: options?.itemBytes ?? 0,
            sheetId: sheet.sheetId,
            phase: sheet.phase,
            ...(sheet.message ? { message: sheet.message } : {}),
            title: sheet.content.title,
            ...(sheet.context === "player"
                ? {
                      source: {
                          // What plays wins over the last pick: the player can move to the stream on its own.
                          current:
                              now?.parentId === parentId
                                  ? now.playbackId
                                      ? "downloaded"
                                      : "online"
                                  : player.nextSource(parentId),
                          canDownloaded: state.playableParentIds.value.has(parentId),
                          canOnline:
                              state.network.value.online && hasDownloadableMedia(sheet.content),
                      },
                  }
                : {}),
            chapters: (options?.chapters ?? []).map((chapter, index) => ({
                ...chapter,
                state: entry
                    ? chapterState(matchChapter(entry, chapter, index, count), done)
                    : "none",
            })),
            selection: sheet.selection,
            ...(sheet.chapter !== undefined ? { chosen: [sheet.chapter] } : {}),
            locked: Boolean(entry),
            appLanguage: appLanguageIn(options?.languages ?? []),
            // For an existing download, where Move can take it.
            volumes: volumeChoices(),
            sparsePlayback: engine.capabilities.sparsePlayback,
            freeBytes: volume?.freeBytes ?? 0,
            reserveBytes: state.storage.value?.reserveBytes ?? 0,
            reclaimableBytes: reclaimable(volume),
            metered: state.network.value.metered,
            // Deleting a download on another volume frees nothing where this one goes.
            existing: state.entries.value
                .filter(
                    (e) =>
                        volume !== undefined && e.volumeId === volume.id && e.parentId !== parentId,
                )
                .map((e) => ({
                    downloadId: e.downloadId,
                    title: e.content.title,
                    bytes: storedBytes(e, state.progress.value.get(e.downloadId)),
                    createdAt: e.createdAt,
                    playing: Boolean(now?.playbackId && now.downloadId === e.downloadId),
                })),
            ...(entry
                ? {
                      download: {
                          ...displayedStatus(entry, progress),
                          ...(volume?.kind === "card" ? { onCard: true } : {}),
                          volumeId: entry.volumeId,
                          bytes: Math.round(storedBytes(entry, progress)),
                          ...(entry.move
                              ? {
                                    move: {
                                        phase: entry.move.phase,
                                        progress:
                                            entry.move.phase === "copying"
                                                ? (state.moveProgress.value.get(entry.downloadId) ??
                                                  0)
                                                : 0,
                                    },
                                }
                              : {}),
                      },
                  }
                : {}),
        };
    }

    async function send(sheet: OpenSheet) {
        if (current !== sheet) return;
        const sent = model(sheet);
        sheet.sentPercent = shownPercent(sent);
        await engine.updateSheet(sent).catch((error) => deps.reportError(error, "sheet"));
    }

    /**
     * Offline, a download is managed from what it holds: its source cannot be read, and waiting for that read to fail
     * would hold the sheet on "Preparing" for nothing.
     */
    function heldOffline(sheet: OpenSheet): boolean {
        const entry = entryOf(sheet);
        if (!entry || state.network.value.online) return false;
        sheet.options = optionsFromEntry(entry);
        sheet.selection = entry.selection;
        sheet.phase = "ready";
        return true;
    }

    /** [send]: false while the sheet is not up yet, as when it opens ready. */
    async function prepare(sheet: OpenSheet, sendIt = true) {
        sheet.phase = "preparing";
        sheet.message = undefined;
        sheet.source = undefined;
        if (heldOffline(sheet)) {
            if (sendIt) await send(sheet);
            return;
        }
        try {
            const { source, options } = await read(sheet.content).work;
            const entry = entryOf(sheet);
            sheet.source = source;
            sheet.options = options;
            // A new download starts on the app's language, whatever language plays.
            const appLanguage = appLanguageIn(options.languages);
            sheet.selection = entry
                ? entry.selection
                : preselect(
                      options,
                      appLanguage ? { ...sheet.hint, audioLanguage: appLanguage } : sheet.hint,
                  );
            sheet.phase = "ready";
        } catch (error) {
            const entry = entryOf(sheet);
            if (entry) {
                // Offline, or with the content out of reach, a download is still managed from what it holds.
                // Without a source nothing can be added.
                sheet.options = optionsFromEntry(entry);
                sheet.selection = entry.selection;
                sheet.phase = "ready";
            } else {
                deps.reportError(error, "sheet-options");
                sheet.phase = "error";
                sheet.message = deps
                    .translator()
                    ?.t(
                        isUnreadable(error)
                            ? "downloads.sheet.unreadable"
                            : "downloads.sheet.error",
                    );
            }
        }
        if (sendIt) await send(sheet);
    }

    async function open(content: ContentDto, options: SheetOptions) {
        if (!engine.capabilities.sheet) return;
        const entry = state.byParent.value.get(content.parentId);
        const hint = options.selection ?? {};
        const sheet: OpenSheet = {
            sheetId: newDownloadId(),
            content,
            context: options.context,
            ...(options.chapter !== undefined ? { chapter: options.chapter } : {}),
            phase: "preparing",
            selection: entry?.selection ?? hintedSelection(hint),
            hint,
        };
        current = sheet;
        // Read already, or a download offline, it opens on its first step rather than on "Preparing".
        const ready =
            (entryOf(sheet) !== undefined && !state.network.value.online) ||
            read(content).done !== undefined;
        if (ready) await prepare(sheet, false);
        try {
            await engine.presentSheet(model(sheet), presentTexts(sheet));
        } catch (error) {
            deps.reportError(error, "present-sheet");
            current = null;
            return;
        }
        if (!ready) await prepare(sheet);
    }

    function warm(content: ContentDto) {
        if (!engine.capabilities.sheet || !hasDownloadableMedia(content)) return;
        read(content).work.catch(() => undefined);
    }

    async function start(
        sheet: OpenSheet,
        action: Extract<DownloadSheetAction, { action: "start" }>,
    ) {
        const content = sheet.content;
        const entry = entryOf(sheet);
        if (!sheet.source || isStandIn(content)) {
            ctx.tell("downloads.notice.start_failed", "error");
            return;
        }
        const replaced =
            entry !== undefined && selectionKey(entry.selection) !== selectionKey(action.selection);
        if (replaced) {
            // Another kind or quality cannot sit beside the stored one: the sheet warned that it downloads again.
            if (!(await removed([entry.downloadId], "sheet-replace"))) {
                ctx.tell("downloads.notice.start_failed", "error");
                return;
            }
        } else if (entry) {
            // An add planned from a changed source would sit beside the old source's files, so no check, no add.
            const check = await lifecycle.checkSource(entry, { content, source: sheet.source });
            if (checkFailed(check)) {
                ctx.tell(check.unreadable ? UNREADABLE : "downloads.notice.start_failed", "error");
                return;
            }
            if (check.gone) {
                const after = state.byId(entry.downloadId);
                ctx.tell(
                    !after || after.status === "revoked"
                        ? "downloads.notice.revoked"
                        : "downloads.notice.start_failed",
                    "error",
                );
                return;
            }
            if (check.deferredChapters.length > 0) {
                const text = deps.translator()?.t(UPDATED_WHILE_PLAYING);
                if (text) player.notice(text);
                return;
            }
        }
        const stored = await storedGroups(deps, content.parentId, content._id);
        const groups = stored ?? (content.memberOf?.length ? content.memberOf : undefined);
        // A download kept without its groups would be revoked by the first access check.
        if (!groups) {
            ctx.tell("downloads.notice.start_failed", "error");
            return;
        }
        // The first download is when the viewer learns why notifications are wanted.
        if (state.entries.value.length === 0) {
            await engine.requestNotificationPermission().catch(() => false);
        }
        const latest = replaced ? undefined : entryOf(sheet);
        const volumeId =
            latest?.volumeId ?? volumeFor(undefined, action.volumeId)?.id ?? "internal";
        if (
            !latest &&
            action.volumeId &&
            action.volumeId !== state.storage.value?.preferredVolumeId
        ) {
            // The engine keeps the last "Save to" answer as where new downloads go.
            await engine.setPreferredVolume(action.volumeId).then(
                (storage) => (state.storage.value = storage),
                (error) => deps.reportError(error, "sheet-volume"),
            );
        }
        try {
            const started = await engine.start({
                downloadId: latest?.downloadId ?? newDownloadId(),
                parentId: content.parentId,
                parentType: content.parentType === DocType.Tag ? "tag" : "post",
                source: sheet.source,
                selection: action.selection,
                chapterIndices: action.chapters,
                content: snapshotFor(content, groups),
                texts: notificationTexts(deps.translator(), content.title),
                volumeId,
                meteredConsent: action.meteredConsent,
                expiresAt: latest ? latest.expiresAt : (content.expiryDate ?? null),
            });
            state.applyEntry(started);
            await lifecycle.started(started);
        } catch (error) {
            deps.reportError(error, "start");
            const code = (error as { code?: string }).code;
            ctx.tell(
                code === "no-space"
                    ? "downloads.notice.no_space"
                    : isUnreadable(error)
                      ? UNREADABLE
                      : "downloads.notice.start_failed",
                "error",
            );
        }
    }

    /** The sheet's Update: removes the unticked chapters, then adds the ticked ones as a start does. */
    async function update(
        sheet: OpenSheet,
        action: Extract<DownloadSheetAction, { action: "update" }>,
    ) {
        const entry = entryOf(sheet);
        if (!entry) return;
        const listed = sheet.options?.chapters ?? [];
        const remove = action.remove
            .map((index) => {
                const chapter = listed[index];
                const own = chapter && matchChapter(entry, chapter, index, listed.length);
                return own ? entry.chapters.indexOf(own) : -1;
            })
            .filter((index) => index >= 0);
        if (remove.length) {
            try {
                const after = await engine.removeChapters(entry.downloadId, remove);
                if (after) state.applyEntry(after);
            } catch (error) {
                const code = (error as { code?: string }).code;
                if (code === "locked") ctx.tell(KEPT_PLAYING);
                else {
                    deps.reportError(error, "remove-chapters");
                    ctx.tell(ACTION_FAILED, "error");
                }
                return;
            }
        }
        if (action.add.length && entryOf(sheet)) {
            await start(sheet, {
                action: "start",
                selection: entry.selection,
                chapters: action.add,
                meteredConsent: action.meteredConsent,
            });
        }
    }

    async function handle(action: DownloadSheetAction & { sheetId: string }) {
        const sheet = current;
        // An action from a sheet no longer shown is stale.
        if (!sheet || action.sheetId !== sheet.sheetId) return;
        const entry = entryOf(sheet);
        let done = true;
        switch (action.action) {
            case "start":
                current = null;
                await start(sheet, action);
                return;
            case "update":
                current = null;
                await update(sheet, action);
                return;
            case "dismissed":
                current = null;
                return;
            case "retry":
                // The spinner shows again at once, rather than the error until the options arrive.
                sheet.phase = "preparing";
                sheet.message = undefined;
                await send(sheet);
                await prepare(sheet);
                return;
            case "source":
                done = await player
                    .chooseSource(sheet.content.parentId, action.value)
                    .catch((error) => {
                        deps.reportError(error, "sheet-source");
                        return false;
                    });
                break;
            case "delete":
                done = await removed(action.downloadIds, "sheet-delete");
                break;
            case "cleanUp":
                done = await ctx.actions.cleanUp().then(
                    () => true,
                    (error) => {
                        deps.reportError(error, "clean-up");
                        return false;
                    },
                );
                break;
            case "pause":
                if (entry) done = await ctx.actions.pause(entry.downloadId);
                break;
            case "resume":
                if (entry) {
                    done = await ctx.actions.resume(entry.downloadId, {
                        meteredConsent: action.meteredConsent,
                    });
                }
                break;
            case "move":
                if (entry) done = await ctx.actions.move(entry.downloadId, action.volumeId);
                break;
            case "remove":
                // Its confirmation said playback stops (`presentTexts`).
                if (entry)
                    done = await removed([entry.downloadId], "sheet-remove", { stopPlaying: true });
                break;
        }
        // A failure shows in the sheet, whose Retry builds the model again as at opening.
        if (!done && current === sheet) {
            sheet.phase = "error";
            sheet.message = deps.translator()?.t(ACTION_FAILED);
        }
        // Sent again whatever the outcome, so the sheet shows the state as it is.
        await send(sheet);
    }

    /**
     * Whether every download named is gone; one the engine does not hold counts as gone. One being played is kept on
     * purpose, which is no failure: the viewer is told it was kept.
     */
    async function removed(
        downloadIds: string[],
        op: string,
        options: { stopPlaying?: boolean } = {},
    ): Promise<boolean> {
        try {
            const results = await ctx.actions.remove(downloadIds, options);
            if (results.some((r) => r.code === "locked")) ctx.tell(KEPT_PLAYING);
            return results.every(
                (r) => r.removed || r.code === "unknown-download" || r.code === "locked",
            );
        } catch (error) {
            deps.reportError(error, op);
            return false;
        }
    }

    return {
        open,
        warm,
        handle,
        refresh() {
            if (current && current.phase !== "preparing") void send(current);
        },
        progressChanged(progress) {
            const sheet = current;
            if (!sheet || sheet.phase !== "ready") return;
            const entry = entryOf(sheet);
            if (entry?.downloadId !== progress.downloadId) return;
            if (entry.move) return;
            const percent = Math.floor(displayedStatus(entry, progress).progress * 100);
            if (percent !== sheet.sentPercent) void send(sheet);
        },
        moveProgressChanged(downloadId) {
            const sheet = current;
            if (!sheet || sheet.phase !== "ready") return;
            if (entryOf(sheet)?.downloadId !== downloadId) return;
            if (shownPercent(model(sheet)) !== sheet.sentPercent) void send(sheet);
        },
    };
}
