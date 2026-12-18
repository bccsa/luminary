<script setup lang="ts">
/**
 * The app-wide media player: one player for audio and video, mounted once, that keeps playing
 * while the viewer browses. Full, it fills the space between the page's top bar and the mobile
 * menu, showing the picture or the cover with the transport; minimised, a bar riding on the menu. `MediaPlayerWrapper` stays mounted in the picture area for as long as an item
 * plays, so minimising never restarts it.
 */
import { rememberHasVideo } from "@/media-player/videoParents";
import { useEventListener } from "@vueuse/core";
import {
    computed,
    inject,
    nextTick,
    onBeforeUnmount,
    onMounted,
    ref,
    watch,
    watchEffect,
} from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import {
    BookOpenIcon,
    ChevronUpIcon,
    ChevronDownIcon,
    FilmIcon,
    MoonIcon,
    MusicalNoteIcon,
    XMarkIcon,
} from "@heroicons/vue/20/solid";
import {
    AUDIO_ONLY_ANGLE_ID,
    chapterIndexAt,
    chapterSegments,
} from "@luminary-media-converter/player-core";
import type {
    ThumbnailSpriteCue,
    Chapter,
    SleepTimerOption,
} from "@luminary-media-converter/player-web";
// Straight from their modules: the player's index also loads the web player, which the native app does not use.
import AudioFullscreen from "@/media-player/player/components/AudioFullscreen.vue";
import {
    createVerticalDrag,
    SETTLE_EASING,
    sheetCloses,
} from "@/media-player/player/ui/dragGesture";
import ScrubPicture from "@/media-player/player/components/ScrubPicture.vue";
import ScrubRoster from "@/media-player/player/components/ScrubRoster.vue";
import type { ScrubPosition } from "@/media-player/player/ui/audioFullscreen";
import { chapterMask } from "@/media-player/player/ui/chapterBar";
import { sidePanelsOpen } from "@/composables/sidePanelsOpen";
import {
    hasChapterSkip,
    nextChapterTime,
    previousChapterTime,
    previousLeavesItem,
    inFirstChapter,
} from "@/media-player/player/ui/chapterSkip";
import { mergeMessages } from "@/media-player/player/messages";
import {
    rosterFineStep,
    rosterStep,
    rosterTileWidth,
    rosterTiles,
} from "@/media-player/player/ui/scrubPreview";
import { StripSpin } from "@/media-player/player/ui/stripSpin";
import { WAVE_TILE_PX, useWaveform, waveBars } from "@/media-player/player/ui/waveform";

import { db, type ContentDto, type Uuid } from "luminary-shared";
import { DateTime } from "luxon";
import MediaPlayerWrapper from "@/media-player/MediaPlayerWrapper.vue";
import type {
    VideoDownloadAction,
    VideoMiniPlayerAction,
    VideoMiniPlayerBar,
    VideoNowPlayingAction,
    VideoNowPlayingDownload,
    VideoNowPlayingScreen,
    VideoNowPlayingTexts,
} from "@/build-time/contracts/video-player/contract";
import { VideoPlayerKey } from "@/build-time/contracts/video-player/token";
import { useDownloads } from "@/build-time/contracts/downloads/token";
import type { DownloadBadge } from "@/build-time/contracts/downloads/contract";
import { useNotificationStore } from "@/stores/notification";
import { nowPlayingDownload } from "./downloadPlayback";
import {
    actOnPlayerNotice,
    dismissPlayerNotice,
    playerNotice,
    showPlayerNotice,
} from "./playerNotice";
import LImage from "@/components/images/LImage.vue";
import { useMobileChromeAutoHide } from "@/composables/useMobileChromeAutoHide";
import { cmsLanguages, isMac } from "@/globalConfig";
import { computeEstimatedReadingMinutes } from "@/util/readingTime";
import LDialog from "@/components/common/LDialog.vue";
import { useBucketInfo } from "@/composables/useBucketInfo";
import { fallbackImageFor } from "@/util/fallbackArtwork";
import {
    coverImageSizes,
    coverImageSrcset,
    coverImageUrl,
    posterImageUrl,
    thumbHashOf,
    thumbHashTint,
} from "./coverImage";
import { deviceOnline, offlineCoverDataUrl, storedArtworkPath } from "./cachedArtwork";
import ThumbHashWash from "./wash/ThumbHashWash.vue";
import { useKnownTexts, useNowPlayingDownloadTexts, usePlayerMessages } from "./usePlayerMessages";
import { useAutoplayMode } from "./autoplayMode";
import { safeAreaTop, swipeMayStartAt } from "./swipeZone";
import { isNativeApp } from "@/util/inAppBrowser";
import {
    autoplayNext,
    dataSaverLevel,
    dataSaverOn,
    subtitlePreference,
    subtitlesOnVideo,
} from "@/globalConfig";
import { keyboardOpen } from "@/composables/useKeyboardOpen";
import { useScreenWakeHold } from "@/composables/screenWakeHolds";
import { PlatformChromeKey } from "@/build-time/contracts/platform-chrome/token";
import MediaPlayerChapters from "./MediaPlayerChapters.vue";
import MediaPlayerMenu from "./MediaPlayerMenu.vue";
import MediaPlayerVolume from "./MediaPlayerVolume.vue";
import AppPromoSlot from "@/build-time/plugins/app-promo/AppPromoSlot.vue";
import PlayerButton from "./PlayerButton.vue";
import { mediaSourceFor } from "@/util/mediaSource";
import { isYouTubeLink } from "@/util/youtube";
import PlayerIcon from "./PlayerIcon.vue";
import { timeEnds } from "./playerTime";
import { TIMELINE_SCRUB_IDLE_MS } from "./player/ui/timelineScrub";
import MediaPlayerMenuItem from "./MediaPlayerMenuItem.vue";
import MediaPlayerUpNext from "./MediaPlayerUpNext.vue";
import { useUpNext } from "./useUpNext";
import { moreNeighbours, type PlayerUpNextItem } from "./player/upNext";
import { useNextUp } from "./useNextUp";
import { useMediaPlayerShortcuts } from "./useMediaPlayerShortcuts";
import { useSearchOverlay } from "@/composables/useSearchOverlay";
import { markPlayerSwap } from "@/util/playerSwap";
import {
    closeMediaPlayer,
    openMediaPlayer,
    expandMediaPlayer,
    mediaPlayerItem,
    mediaPlayerOpening,
    mediaPlayerView,
    minimiseMediaPlayer,
    chosenAudio,
    opensAsAudio,
    sleepTimerDefault,
    dataSaverOverride,
    playbackDataSaverLevel,
} from "./mediaPlayer";

const { t } = useI18n();
const { known, textOr } = useKnownTexts();
const router = useRouter();

/** The speeds every speed menu offers, the player's own included, so a speed set in one is ticked in the others. */
const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];
const SKIP_SECONDS = 10;
/**
 * When a pull down lets go of what it moves: a quarter of its height, or a flick (a tenth of it, at a brisk
 * swipe's speed). Anything less springs back.
 */
const LET_GO_FRACTION = 0.25;
const THROW_MIN_FRACTION = 0.1;
/** In px per ms. */
const THROW_SPEED = 0.6;
function letsGo(moved: number, speed: number, height: number): boolean {
    return (
        moved > height * LET_GO_FRACTION ||
        (moved > height * THROW_MIN_FRACTION && speed > THROW_SPEED)
    );
}

const engine = ref<InstanceType<typeof MediaPlayerWrapper> | null>(null);
const handle = computed(() => engine.value?.player ?? null);
const controller = computed(() => handle.value?.controller ?? null);
const state = computed(() => handle.value?.state ?? null);

const item = mediaPlayerItem;
const expanded = computed(() => mediaPlayerView.value === "expanded");
const content = computed(() => item.value?.content);

/** The lists the sheet under the picture offers: this video's chapters, and what leads to other videos. */
type SheetTab = "upnext" | "chapters";
/** The tab the sheet under the picture shows; none while it is closed. */
const sheetTab = ref<SheetTab | null>(null);
/** The tag the Up next lists are narrowed to; it goes with the video, and the next one starts at All. */
const upNextTag = ref<Uuid | null>(null);
const upNext = useUpNext(content, upNextTag);

const videoPlayerService = inject(VideoPlayerKey, undefined);
const downloadsProvided = useDownloads();
/**
 * Downloads, where a service is there and the player plays them; without them nothing of downloads shows. The
 * player's answer can arrive after this is set up, so it is followed as it changes.
 */
const downloadsService = computed(() =>
    videoPlayerService?.playsDownloads ? downloadsProvided.value : undefined,
);
const autoplayWithDownloads = computed(() => useAutoplayMode(downloadsProvided.value));
/** Which items autoplay carries on to; undefined without downloads, where it is any. */
const autoplay = computed(() => (downloadsService.value ? autoplayWithDownloads.value : undefined));
const { nextContents, nextUp, browseContents, browseUpNext } = useNextUp(
    upNext,
    () => content.value?.parentId,
    () =>
        autoplay.value?.mode.value === "downloaded"
            ? downloadsService.value?.playableParentIds.value
            : undefined,
);
/** The items up next for the player's own panel and strip, those on the device marked. */
function markDownloaded(items: PlayerUpNextItem[], docs: ContentDto[]) {
    const service = downloadsService.value;
    const playable = service?.playableParentIds.value;
    const badges = service?.badges.value;
    if (!playable?.size && !badges?.size) return items;
    return items.map((entry, i) => {
        const doc = docs[i];
        if (!doc) return entry;
        const badge = badges?.get(doc.parentId);
        const marked = badge && badge.state !== "none";
        if (!playable?.has(doc.parentId) && !marked) return entry;
        return {
            ...entry,
            ...(entry.current
                ? {}
                : { subtitle: downloadDetail(doc.parentId, badge) ?? entry.subtitle }),
            ...(playable?.has(doc.parentId) ? { downloaded: true } : {}),
            // The More list's mark: the same five states as the tiles' (#2690 board 4).
            ...(marked ? { downloadBadge: badge.state } : {}),
            ...(badge?.state === "progress" ? { downloadPercent: badge.percent } : {}),
        };
    });
}
const playerUpNext = computed(() => markDownloaded(browseUpNext.value, browseContents.value));
/** A More row's line for an item with a download: "Video", "Audio · 3 of 8 chapters", "Downloading · 64%" (#2690). */
function downloadDetail(parentId: Uuid, badge: DownloadBadge | undefined): string | undefined {
    if (badge?.state === "progress")
        return textOr("downloads.now_playing.more_downloading", "Downloading · {percent}%", {
            percent: String(badge.percent),
        }).replace("{percent}", String(badge.percent));
    const entry = downloadsService.value?.entryFor(parentId);
    if (!entry) return undefined;
    const kind =
        entry.selection.kind === "audio"
            ? textOr("downloads.page.kind_audio", "Audio")
            : textOr("downloads.page.kind_video", "Video");
    const total = entry.chapters.length;
    const done = new Set(
        entry.units.filter((unit) => unit.state === "done").map((unit) => unit.unitId),
    );
    const held = entry.chapters.filter(
        (c) => c.unitIds.length && c.unitIds.every((id) => done.has(id)),
    ).length;
    const part =
        total && held < total
            ? textOr("downloads.page.chapters", "{done} of {total} chapters", {
                  done: String(held),
                  total: String(total),
              })
                  .replace("{done}", String(held))
                  .replace("{total}", String(total))
            : undefined;
    return [kind, part].filter(Boolean).join(" · ");
}
/** How many items up next are on the device, for the autoplay menu's "Downloaded only" line. */
const downloadedAfter = computed(() => {
    const playable = downloadsService.value?.playableParentIds.value;
    if (!playable) return 0;
    const here = content.value?.parentId;
    return new Set(
        browseContents.value
            .map((doc) => doc?.parentId)
            .filter((id) => id && id !== here && playable.has(id)),
    ).size;
});
/** Autoplay has nothing to play next in its mode: the screen greys its row out with the reason. */
const nothingNext = computed(() => !nextContents.value.length);
const playerNextUp = computed(() => markDownloaded(nextUp.value, nextContents.value));
/** Up next has had something to offer for this video: the tab stays while a new choice loads. */
const hadUpNext = ref(false);
watch(
    () => content.value?.parentId,
    () => {
        upNextTag.value = null;
        hadUpNext.value = false;
    },
);
watch(
    () => upNext.value.series.length + upNext.value.next.length + upNext.value.related.length,
    (count) => {
        if (count) hadUpNext.value = true;
    },
    { immediate: true },
);
const chapters = computed(() => state.value?.chapters ?? []);
/**
 * The tabs that have something to show; none when the video has no chapters and nothing leads on
 * from it. What the content says (its summary, article and tags) is on its page, which the bar at
 * the foot opens.
 */
const tabs = computed<{ id: SheetTab; label: string }[]>(() => [
    // Chapters come first: they belong to this video, ahead of what leads to others.
    ...(chapters.value.length
        ? [{ id: "chapters" as const, label: t("media_player.chapters") }]
        : []),
    // A chosen tag that has nothing left, or lists still loading, keep the tab: the viewer goes back to All.
    ...(upNext.value.series.length ||
    upNext.value.next.length ||
    upNext.value.related.length ||
    upNextTag.value ||
    hadUpNext.value
        ? [{ id: "upnext" as const, label: t("media_player.more") }]
        : []),
]);
const sheetLabel = computed(() =>
    sheetTab.value === "chapters"
        ? t("media_player.chapters")
        : (tabs.value.find((tab) => tab.id === sheetTab.value)?.label ?? ""),
);
const pictureEl = ref<HTMLElement | null>(null);
const sectionEl = ref<HTMLElement | null>(null);
/** Where the sheet starts: just under the picture, which stays in view. */
const sheetTop = ref(0);
/** The shortest stretch a drag's speed is read over. */
const MIN_SPEED_SAMPLE_MS = 4;
/** How long the sheet takes to slide away or spring back once let go (native's sheet slide). */
const SHEET_SLIDE_MS = 300;
const sheetDragY = ref(0);
const sheetDragging = ref(false);
/** Sliding out: the sheet is on its way off, and goes when it has gone. */
const sheetLeaving = ref(false);
const sheetEl = ref<HTMLElement | null>(null);
let sheetLeaveTimer: ReturnType<typeof setTimeout> | undefined;
const sheetScrollerOf = (target: EventTarget | null): HTMLElement | null =>
    target instanceof Element ? target.closest<HTMLElement>(".overflow-y-auto") : null;
/** A pull down follows the pointer: from the sheet's head at any time, from its list once that is at its top. */
const sheetGesture = createVerticalDrag({
    claim: (dy, target) => {
        if (dy <= 0 || sheetLeaving.value) return false;
        const scroller = sheetScrollerOf(target);
        return !scroller || scroller.scrollTop <= 0;
    },
    scroller: sheetScrollerOf,
    move: (dy) => {
        sheetDragging.value = true;
        sheetDragY.value = Math.max(0, dy);
    },
    end: ({ dy, velocity, lifted }) => {
        sheetDragging.value = false;
        if (lifted && sheetCloses(dy, velocity, sheetEl.value?.offsetHeight || window.innerHeight))
            closeSheet();
        else sheetDragY.value = 0;
    },
});
onBeforeUnmount(() => {
    clearTimeout(sheetLeaveTimer);
    sheetGesture.dispose();
});
function closeSheet() {
    // Out through the foot of the player, then gone: an element that is removed cannot slide.
    sheetLeaving.value = true;
    sheetDragY.value = sheetEl.value?.offsetHeight || window.innerHeight;
    clearTimeout(sheetLeaveTimer);
    sheetLeaveTimer = setTimeout(() => {
        sheetTab.value = null;
        sheetLeaving.value = false;
        sheetDragY.value = 0;
    }, SHEET_SLIDE_MS);
}

/** A tab of the open sheet: it shows that one, and the sheet stays where it is. */
function selectTab(tab: SheetTab) {
    sheetTab.value = tab;
}
async function toggleTab(tab: SheetTab) {
    sheetTab.value = sheetTab.value === tab ? null : tab;
    if (!sheetTab.value) return;
    await nextTick();
    const picture = pictureEl.value?.getBoundingClientRect();
    const section = sectionEl.value?.getBoundingClientRect();
    sheetTop.value = picture && section ? picture.bottom - section.top : 0;
}
// Another item, or the player gone: the sheet closes with it. So does a tab whose content went.
watch(
    () => item.value?.content._id,
    () => (sheetTab.value = null),
);
watch(expanded, (isExpanded) => {
    if (!isExpanded) sheetTab.value = null;
});
watch([tabs, chapters], ([available, chapterList]) => {
    if (sheetTab.value === "chapters") {
        if (!chapterList.length) sheetTab.value = null;
    } else if (sheetTab.value && !available.some((tab) => tab.id === sheetTab.value)) {
        sheetTab.value = null;
    }
});

/**
 * A frame of the video for a chapter row to lead with; none until the video's thumbnails have
 * arrived, and none for a video encoded without them.
 */
function chapterCueAt(time: number) {
    return state.value?.thumbnailsReady
        ? (handle.value?.controller?.thumbnailAt(time) ?? null)
        : null;
}

/** A chapter: the picture goes there, and plays on. */
function playChapter(chapter: Chapter) {
    handle.value?.seek(chapter.startTime);
    void handle.value?.play();
}

/**
 * A video picked to play next is on its way from the tap until it plays: the page fetches its key and loads it
 * meanwhile, while the video before stands paused. The screen shows the player busy through that, for a while at most.
 */
const SWAP_LIMIT_MS = 15_000;
const swapping = ref(false);
let swapLimit: ReturnType<typeof setTimeout> | undefined;
function startSwap() {
    swapping.value = true;
    clearTimeout(swapLimit);
    swapLimit = setTimeout(() => (swapping.value = false), SWAP_LIMIT_MS);
}
watch(
    () => [item.value?.content._id, state.value?.playing === true, state.value?.lifecycle] as const,
    ([, isPlaying, lifecycle], before) => {
        const sameItem = before && before[0] === item.value?.content._id;
        if (swapping.value && sameItem && (isPlaying || lifecycle === "error")) {
            swapping.value = false;
            clearTimeout(swapLimit);
        }
    },
);
onBeforeUnmount(() => clearTimeout(swapLimit));

/** Another video, offered under this one: it takes the player. */
function playNext(next: ContentDto) {
    startSwap();
    // Carry the viewer's current mode over, or the next one would fall back to Data Saver's default
    openMediaPlayer(next, item.value?.language, { audio: audioMode.value });
}

/**
 * A next video, chosen in full-screen: it takes the player, which stays mounted and expanded so
 * full-screen carries on, and its page opens behind. The route change would minimise the player, which
 * is let through only for this one.
 */
/** No way out to an article read in a minute or less; its page hides the reading time then too. */
const canRead = computed(() => {
    const doc = content.value;
    if (!doc?.slug) return false;
    const wpm = cmsLanguages.value.find((l) => l._id === doc.language)?.averageReadingSpeed;
    return computeEstimatedReadingMinutes(doc.wordCount ?? 0, wpm) > 1;
});

/**
 * Back to the page of what plays, from the full player: the route change minimises it; already on that page, the
 * player only minimises.
 */
function openArticle() {
    const slug = content.value?.slug;
    if (!slug) return;
    const current = router.currentRoute.value;
    if (current.name === "content" && current.params.slug === slug) minimiseMediaPlayer();
    else void router.push({ name: "content", params: { slug } });
}

function swapToNext(id: string) {
    const next = browseContents.value.find((doc) => doc._id === id);
    if (!next || next.parentId === content.value?.parentId) return;
    const location = { name: "content", params: { slug: next.slug } };
    markPlayerSwap(router.resolve(location).fullPath);
    startSwap();
    openMediaPlayer(next, item.value?.language);
    void router.push(location);
}

// On a phone the full player covers the page's top bar and the mobile menu, and puts the chrome
// away with them: the status bar steps aside with it in the packaged app, for a screen of its own.
// Minimising hands the page back with its bars showing, whatever its scroll had done meanwhile.
const mobileChrome = useMobileChromeAutoHide();

// Pages keep their content clear of the bar through --media-bar-h, as they do for the menu.
const bar = ref<HTMLElement | null>(null);
let barObserver: ResizeObserver | null = null;
function publishBarHeight() {
    sendBarFrame();
    const height = bar.value?.getBoundingClientRect().height ?? 0;
    if (height > 0) document.documentElement.style.setProperty("--media-bar-h", `${height}px`);
    else document.documentElement.style.removeProperty("--media-bar-h");
}
watch(bar, (element, previous) => {
    if (previous) barObserver?.unobserve(previous);
    if (element) barObserver?.observe(element);
    publishBarHeight();
});
onMounted(() => {
    if (typeof ResizeObserver !== "undefined") barObserver = new ResizeObserver(publishBarHeight);
});
onBeforeUnmount(() => {
    barObserver?.disconnect();
    document.documentElement.style.removeProperty("--media-bar-h");
});

// Read once per item: switching Data Saver, or the mode, mid-play changes the next item, not this one.
const startAudio = ref(false);
watch(
    () => item.value?.content._id,
    () => (startAudio.value = item.value ? opensAsAudio(item.value) : false),
    { immediate: true },
);

/** Audio was asked for and the audio-only source is still loading: the picture would only be frozen until it arrives. */
const audioRequested = ref(false);
/** The viewer chose sound, and the platform turned the picture off in place rather than loading the sound angle. */
const videoOffByChoice = ref(false);
/**
 * The item opens as sound and the player has not yet said which angle it loaded: the screen shows the sound's from
 * the start, rather than the picture's for the moment before the player reports.
 */
const startingAsAudio = ref(false);
watch(
    () => item.value?.content._id,
    () => (startingAsAudio.value = startAudio.value),
    { immediate: true },
);
watch(
    () =>
        [
            state.value?.activeAngleId,
            state.value?.isAudioOnly,
            state.value?.playing,
            state.value?.lifecycle,
        ] as const,
    ([angle, audioOnly, isPlaying, lifecycle]) => {
        if (!startingAsAudio.value) return;
        // Loaded as sound (audioMode says so itself from here), or it fell back to a picture and plays, or failed.
        if (angle === AUDIO_ONLY_ANGLE_ID || audioOnly || isPlaying || lifecycle === "error")
            startingAsAudio.value = false;
    },
);
const reportedAudio = computed(
    () =>
        startingAsAudio.value ||
        (!!state.value &&
            (audioRequested.value ||
                videoOffByChoice.value ||
                state.value.isAudioOnly ||
                state.value.activeAngleId === AUDIO_ONLY_ANGLE_ID)),
);
/**
 * A reload of the same item (a retry, a late key) starts from a blank state that names no angle until it has
 * loaded: the mode it had stands meanwhile, so the cover does not give way to an empty picture.
 */
const audioMode = ref(false);
watch(
    () => [reportedAudio.value, state.value?.lifecycle, item.value?.content._id] as const,
    ([audio, lifecycle, id], before) => {
        const sameItem = before !== undefined && id === before[2];
        if (sameItem && !audio && audioMode.value && lifecycle !== "ready") return;
        audioMode.value = audio;
    },
    { immediate: true, flush: "sync" },
);
const playing = computed(() => state.value?.playing ?? false);
const currentTime = computed(() => state.value?.currentTime ?? 0);
const duration = computed(() => state.value?.duration ?? 0);
/** A live stream: the player says so (an engine reports no length for one), or the length is infinite. */
const live = computed(() => state.value?.live === true || duration.value === Infinity);
/**
 * The duration has arrived. Until then nothing about seeking is known, and a live stream has not yet
 * said so (it reports an infinite duration): the skip buttons, the bar and the speed are kept out of
 * sight, in their place (the speed is left out until then, so the row of buttons stays centred), so a live
 * stream does not show them for a moment and then take them away.
 */
const timeKnown = computed(() => duration.value > 0);
/**
 * The source is on its way and nothing has played yet: the picture is still black and the play
 * button would say "paused" for a moment that is only loading. A spinner takes the play button's place.
 */
const starting = computed(() => {
    if (!item.value || state.value?.lifecycle === "error") return false;
    // A video hosted by YouTube has no player to wait for until the viewer has chosen to play it: its notice
    // stands there, with nothing to report. After that it reports like any other.
    if (!state.value && isYouTubeLink(mediaSourceFor(item.value.content))) return false;
    if (!state.value) return true;
    if (state.value.lifecycle === "loading") return true;
    return (
        state.value.lifecycle === "ready" &&
        !playing.value &&
        !state.value.ended &&
        // A live stream has no length to wait for, so paused it is not starting.
        !live.value &&
        duration.value === 0
    );
});
// The page's Play spinner stops once the player has set the item up, or failed to.
watch([() => item.value?.content._id, starting], ([id, isStarting]) => {
    if (id && id === mediaPlayerOpening.value && !isStarting) mediaPlayerOpening.value = null;
});
/**
 * The item's picture has drawn: time has moved while it plays. Until then the now-playing stage keeps the item's own
 * image over it, so neither black nor the last item's frame shows while the next one loads.
 */
const pictureDrawn = ref(false);
watch(
    () => item.value?.content._id,
    () => (pictureDrawn.value = false),
);
watch(currentTime, (time, before) => {
    if (!pictureDrawn.value && playing.value && !starting.value && time > 0 && time !== before)
        pictureDrawn.value = true;
});
/**
 * The engine has run out of data mid-play (the connection dropped, or is too slow): the picture is
 * whatever native has left, often black, and nothing says why. A spinner over it does.
 */
const stalled = computed(() => !starting.value && state.value?.stalled === true);
/** The handle reads mute and volume off the player without telling anyone: a change made here re-reads them. */
const volumeRead = ref(0);
const muted = computed(() => (volumeRead.value, handle.value?.muted === true));
const volume = computed(() => (volumeRead.value, handle.value?.volume ?? 1));
/**
 * With a mouse, the page sets the volume itself, on a card over the mute button; a touch screen has the
 * device's own buttons, and a phone's player keeps its own volume (no `setVolume`).
 */
const finePointerQuery = window.matchMedia("(pointer: fine)");
const finePointer = ref(finePointerQuery.matches);
const onPointerChange = (event: MediaQueryListEvent) => (finePointer.value = event.matches);
finePointerQuery.addEventListener("change", onPointerChange);
onBeforeUnmount(() => finePointerQuery.removeEventListener("change", onPointerChange));
const volumeCardWanted = computed(() => finePointer.value && !!handle.value?.setVolume);
function setMuted(next: boolean) {
    handle.value?.setMuted?.(next);
    volumeRead.value++;
}
function setVolume(next: number) {
    const player = handle.value;
    if (!player?.setVolume) return;
    // Raising the volume of a muted player unmutes it, as the player's own plus button does.
    if (next > volume.value && muted.value) player.setMuted?.(false);
    player.setVolume(Math.min(1, Math.max(0, Math.round(next * 100) / 100)));
    volumeRead.value++;
}
const VOLUME_STEP = 0.1;
const stepVolume = (direction: 1 | -1) => setVolume(volume.value + direction * VOLUME_STEP);

/**
 * The platform draws the video behind the page, in the picture area, which is left transparent;
 * the rest of the page behind the full player is hidden by the class below.
 */
const inlineVideo = computed(() => engine.value?.inlineActive === true);
/** The picture's shape, from the best rendition the master states, so a 4:3 or a square video is not boxed in 16:9. */
const stageAspect = computed(() => {
    const best = state.value?.qualities?.find((q) => q.width && q.height);
    return best ? Math.min(2.4, Math.max(0.5, best.width! / best.height!)) : undefined;
});
/** The packaged app draws the subtitles at the foot of the video's place, so this leaves a band there for them. */
const captionBand = computed(
    () => !subtitlesOnVideo.value && isNativeApp() && (state.value?.subtitleTracks.length ?? 0) > 0,
);
/**
 * In a browser the subtitles go under the picture, unless the viewer keeps them on it: the words are drawn there and
 * the browser's own drawing is hidden. The packaged apps draw their own.
 */
const webCaptionsBelow = computed(
    () =>
        !isNativeApp() &&
        !subtitlesOnVideo.value &&
        !audioMode.value &&
        !!state.value?.activeSubtitleTrackId,
);
/**
 * The band under the picture, wherever the subtitles go there: a browser's words need it as much as the app's, or
 * they fall on the title. Kept while they are off, so turning them on does not move the screen.
 */
const screenCaptionBand = computed(
    () => !subtitlesOnVideo.value && (state.value?.subtitleTracks.length ?? 0) > 0,
);
/** A menu or the chapters panel is over the now-playing screen: the platform's own subtitles must not draw across it. */
const screenCovered = ref(false);
const webCaption = computed(() => {
    if (!webCaptionsBelow.value) return "";
    const time = currentTime.value;
    return (
        (handle.value?.subtitleCues ?? []).find((cue) => cue.start <= time && time < cue.end)
            ?.text ?? ""
    );
});
// The platform's own screen covers the page: a see-through page would show the window behind it while that opens.
const inlineHole = computed(
    () => expanded.value && inlineVideo.value && !audioMode.value && !nativeOwnsScreen.value,
);

/** `seconds` as a share of the duration, 0 while there is none. */
function fraction(seconds: number): number {
    return duration.value > 0 && Number.isFinite(duration.value)
        ? Math.min(Math.max(seconds / duration.value, 0), 1)
        : 0;
}
/**
 * Where the viewer's finger holds the bar while it is dragged, and for a moment after it is let go,
 * until playback has caught up: the bar and the time follow the finger, not the playing position,
 * which would pull the dot back on every update.
 */
const scrubTime = ref<number | null>(null);
const shownTime = computed(() => scrubTime.value ?? currentTime.value);
const progress = computed(() => fraction(shownTime.value));
/** The time row under the bar: what has played, and what is left, as the full-screen skin shows them. */
const timeRow = computed(() => timeEnds(shownTime.value, duration.value));
/** The most a seek is given to land before the bar follows playback again. */
const SCRUB_HOLD_MS = 1500;
let scrubTimer: ReturnType<typeof setTimeout> | undefined;
/** The finger is up: playback is being waited on. */
let released = false;
function endScrub() {
    clearTimeout(scrubTimer);
    fingerDown.value = false;
    released = false;
    scrubTime.value = null;
}
onBeforeUnmount(() => clearTimeout(scrubTimer));
/** The browser took the drag over: a roster the press had open still counts as let go there, as its change may never come. */
function cancelScrub(event: Event) {
    if (rosterOpened) seekTo(event);
    else endScrub();
}
function scrub(event: Event) {
    clearTimeout(scrubTimer);
    released = false;
    scrubTime.value = Number((event.target as HTMLInputElement).value);
    fingerDown.value = true;
    measurePicture();
}
// Playback reaching where it was sent hands the bar back to it.
watch(currentTime, (time) => {
    if (scrubTime.value !== null && released && Math.abs(time - scrubTime.value) < 2) endScrub();
});
const loaded = computed(() => fraction(state.value?.bufferedEnd ?? 0));

/**
 * The frames of the video around the finger, shown above the bar while it is dragged: the stretch of the
 * video around the dot, sliding past a marker kept under it, as in full-screen. Present only when the
 * video has scrub frames; one without them shows the time label alone.
 */
const pictureWidth = ref(0);
/** The bar's side padding (`px-10`) and the dot's own inset, which the marker has to follow. */
const SEEK_PADDING_PX = 40;
const SEEK_THUMB_INSET_PX = 8;
function measurePicture() {
    pictureWidth.value = pictureEl.value?.getBoundingClientRect().width ?? 0;
}
/** Half a 16:9 frame a sixth of the width (168–340 px wide), so the strip stays low over the picture. */
const rosterHeightFor = (width: number) =>
    Math.round((Math.min(340, Math.max(168, width / 6)) * 9) / 32);
const rosterHeight = computed(() => rosterHeightFor(pictureWidth.value));
/** The strip of frames for a moment, `step` seconds to a frame, with the marker `markerX` px from the left. */
function buildRoster(time: number, markerX: number, step: number, width = pictureWidth.value) {
    const instance = controller.value;
    if (!instance || !(duration.value > 0) || !(width > 0)) return null;
    const sample = instance.thumbnailAt(0);
    const framed = !!sample?.w && !!sample.h;
    // Without frames the strip still stands, its tiles dark, for the waveform over them.
    if (!framed && !waveform.value) return null;
    const height = rosterHeightFor(width);
    const tileWidth = framed
        ? rosterTileWidth(height, sample!.w!, sample!.h!, window.devicePixelRatio)
        : WAVE_TILE_PX;
    const tiles = rosterTiles(time, markerX, width, tileWidth, step, duration.value).map(
        (tile) => ({
            // A different step makes the same index a different slot, so the step is part of the identity.
            key: `${step}:${tile.index}`,
            left: tile.left,
            width: tile.width,
            time: tile.time,
            cue: framed ? instance.thumbnailAt(tile.time) : null,
        }),
    );
    // The sound's waveform over the frames, at their own scale, so each bar stands over its moment.
    const wave = waveform.value;
    const timeline = engine.value?.playback?.timeline;
    const bars =
        wave && !live.value
            ? waveBars(wave, {
                  time,
                  markerX,
                  width,
                  duration: duration.value,
                  step,
                  pxPerSecond: tileWidth / step,
                  ...(timeline
                      ? {
                            toFull: (local: number) => timeline.toFull(local),
                            fullDuration: timeline.fullDuration,
                        }
                      : {}),
              })
            : null;
    // Without frames the strip lies on the cover's wash rather than bare tiles.
    const wash = framed ? undefined : nowPlayingHash.value;
    return { tiles, tileWidth, height, markerX, time, step, waveBars: bars, wash };
}

/**
 * The now-playing screen's timeline under a drag: the picture shows the one frame under the finger, as the video
 * player's own scrub preview does, with no strip. Null when it is let go.
 */
const nowPlayingScrub = ref<ScrubPosition | null>(null);
/** The strip a tap on the now-playing timeline holds open, for slow scrubbing, as in full-screen. */
const nowPlayingPin = ref<{
    width: number;
    bottom: number;
    markerX: number;
    left: number;
} | null>(null);
const nowPlayingRoster = computed(() => {
    if (nowPlayingScrub.value) return null;
    // Sound alone shows the same strip: its frames when the item has them, else dark tiles under the wave.
    if (!state.value?.thumbnailsReady && !(audioMode.value && waveStrip.value)) return null;
    const pin = nowPlayingPin.value;
    if (!pin) return null;
    const roster = buildRoster(
        pinnedTime.value,
        pin.markerX,
        rosterFineStep(duration.value),
        pin.width,
    );
    return roster && { ...roster, bottom: pin.bottom, left: pin.left, width: pin.width };
});

/** The sound's loudness curve, drawn over the strip a tap on the now-playing timeline opens. */
const waveform = useWaveform(computed(() => engine.value?.waveformUrl));
const waveStrip = computed(() => !!waveform.value && !live.value && duration.value > 0);
/** Sound alone has a strip to open: its frames, or the waveform over dark tiles. */
const soundStrip = computed(() => !!state.value?.thumbnailsReady || waveStrip.value);
/** The wide window's own sound screen is up over the card: the strip is drawn in it, not in the screen under it. */
const overlayHoldsStrip = computed(() => audioFullscreen.value && !nowPlaying.value);
/** The now-playing strip up: frames, or for sound alone without them dark tiles, under the waveform. */
const nowPlayingStrip = computed(() => nowPlayingRoster.value);
let nowPlayingStartX = 0;
/** The frames up are the player's, which a tap on its bar opened and which it closes. */
let heldByPlayer = false;
function onNowPlayingScrub(position: ScrubPosition | null) {
    // Held by the player, which a tap opened: it pauses, closes and resumes on its own. The frames are
    // pinned where it says, so they can be dragged, and go when it closes them.
    if (position?.held) {
        heldByPlayer = true;
        // The player pauses and resumes around its own drags: nothing here is to resume after it.
        rosterOpened = false;
        resumeAfterScrub = false;
        nowPlayingScrub.value = null;
        nowPlayingPin.value = {
            width: position.width,
            bottom: position.bottom,
            markerX: position.markerX,
            left: position.left ?? 0,
        };
        anchorPin(position.time);
        return;
    }
    if (!position && heldByPlayer) {
        heldByPlayer = false;
        unpinRoster();
        return;
    }
    if (position) {
        // A drag puts any strip away: the picture shows the dragged frame alone.
        heldByPlayer = false;
        if (nowPlayingPin.value) unpinRoster();
        const first = nowPlayingScrub.value === null;
        nowPlayingScrub.value = position;
        if (first) nowPlayingStartX = position.markerX;
        // A mouse's drag waits for the video here; a finger's, the player holds and resumes itself.
        if (Math.abs(position.markerX - nowPlayingStartX) > TAP_SLOP_PX) pauseForScrub();
        return;
    }
    nowPlayingScrub.value = null;
    resumeFromScrub();
}

/** The finger is on the bar. (`scrubTime` outlives it until playback arrives, so it cannot say.) */
const fingerDown = ref(false);

/**
 * The frames stay up after the finger lifts, as in full-screen, until a press lands outside the bar and
 * the frames.
 */
const rosterPinned = ref(false);
/** Where the pinned frames sit after a seek, until playback arrives; following it sooner would snap them back. Null follows playback. */
const pinnedAt = ref<number | null>(null);
/** The most a seek is given to land before the pinned frames follow playback again. */
const PIN_ANCHOR_MS = 1500;
let pinAnchorTimer: ReturnType<typeof setTimeout> | undefined;
function anchorPin(time: number) {
    pinnedAt.value = time;
    clearTimeout(pinAnchorTimer);
    pinAnchorTimer = setTimeout(() => (pinnedAt.value = null), PIN_ANCHOR_MS);
}
function releasePin() {
    pinnedAt.value = null;
    clearTimeout(pinAnchorTimer);
}
onBeforeUnmount(() => clearTimeout(pinAnchorTimer));

/** The playhead read every frame while frames are pinned: `currentTime` arrives a few times a second, which steps the strip. */
const pinnedPlayhead = ref(0);
let playheadBase = { time: 0, at: 0 };
let playheadFrame = 0;
watch(
    currentTime,
    (time) => {
        playheadBase = { time, at: performance.now() };
        // Paused, nothing reads it every frame: a seek still moves the strip.
        if (!playheadFrame)
            pinnedPlayhead.value = Math.min(time, Math.max(0, duration.value - 0.001));
    },
    { immediate: true },
);
/** Every frame redraws the page, so it runs only while playback moves the strip. */
function trackPlayhead() {
    const { time, at } = playheadBase;
    const rate = state.value?.playbackRate ?? 1;
    const ahead = playing.value ? ((performance.now() - at) / 1000) * rate : 0;
    pinnedPlayhead.value = Math.min(time + ahead, Math.max(0, duration.value - 0.001));
    playheadFrame = playing.value ? requestAnimationFrame(trackPlayhead) : 0;
}
function stopTrackingPlayhead() {
    cancelAnimationFrame(playheadFrame);
    playheadFrame = 0;
}
const pinnedTime = computed(() => rosterDrag.value?.time ?? pinnedAt.value ?? pinnedPlayhead.value);
// Playback reaching the seek hands the strip back to it.
watch(pinnedPlayhead, (time) => {
    if (pinnedAt.value !== null && Math.abs(time - pinnedAt.value) < 0.75) releasePin();
});

interface RosterDrag {
    startX: number;
    lastX: number;
    time: number;
    moved: boolean;
}
/** The pinned frames being dragged: the slow, precise way through the video. */
const rosterDrag = ref<RosterDrag | null>(null);
/** A flick carries the frames on after the finger lifts; the video goes where they stop. */
const rosterSpin = new StripSpin();
onBeforeUnmount(() => rosterSpin.stop());
/** How far a finger may wander and still be tapping a frame rather than dragging the strip. */
const TAP_SLOP_PX = 10;

/**
 * While the bar is held, the fast way through the video: the frames follow the dot along the bar, several
 * seconds to a frame. Once let go the marker stays where the dot was, and they are finer, to be dragged.
 */
/** Where the held bar's dot is, which the pinned frames' marker keeps once the finger lifts. */
const heldMarkerX = computed(() => {
    const barWidth = pictureWidth.value - 2 * SEEK_PADDING_PX - 2 * SEEK_THUMB_INSET_PX;
    return SEEK_PADDING_PX + SEEK_THUMB_INSET_PX + barWidth * fraction(shownTime.value);
});
const pinnedMarkerX = ref<number | null>(null);
const heldRoster = computed(() => {
    // Sound alone has no picture to show frames of.
    if (!(fingerDown.value || rosterPinned.value) || !state.value?.thumbnailsReady) return null;
    if (audioMode.value) return null;
    if (!fingerDown.value) {
        return buildRoster(
            pinnedTime.value,
            pinnedMarkerX.value ?? pictureWidth.value / 2,
            rosterFineStep(duration.value),
        );
    }
    const time = shownTime.value;
    const barWidth = pictureWidth.value - 2 * SEEK_PADDING_PX - 2 * SEEK_THUMB_INSET_PX;
    const markerX = SEEK_PADDING_PX + SEEK_THUMB_INSET_PX + barWidth * fraction(time);
    return buildRoster(time, markerX, rosterStep(duration.value));
});

/** The pinned frames being dragged: the desktop strip over the picture, or the now-playing screen's. */
const dragRoster = computed(() => (nowPlayingPin.value ? nowPlayingStrip.value : heldRoster.value));

/**
 * The time the frame over the picture is for: while the bar is held or the pinned frames are dragged, on
 * the picture or on the now-playing screen's stage. Null when no frame is up.
 */
const scrubPictureTime = computed<number | null>(() => {
    if (audioMode.value || !state.value?.thumbnailsReady) return null;
    if (screen.value) {
        if (nowPlayingScrub.value) return nowPlayingScrub.value.time;
        return nowPlayingPin.value && rosterDrag.value?.moved ? pinnedTime.value : null;
    }
    if (fingerDown.value) return shownTime.value;
    return rosterDrag.value?.moved ? pinnedTime.value : null;
});
const scrubCue = computed(() => {
    const time = scrubPictureTime.value;
    if (time === null || !controller.value) return null;
    return controller.value.thumbnailAt(Math.min(time, duration.value - 0.001));
});
/** Held while the frame is up, so a gap between cues keeps the last frame rather than blanking. */
const lastScrubCue = ref<ThumbnailSpriteCue | null>(null);
watch(scrubCue, (cue) => {
    if (cue) lastScrubCue.value = cue;
});
watch(scrubPictureTime, (time) => {
    if (time === null) lastScrubCue.value = null;
});
const scrubPictureCue = computed(() =>
    scrubPictureTime.value === null ? null : (scrubCue.value ?? lastScrubCue.value),
);
// The player fetches the sheets of the frames on show here first, or they load only as each tile is drawn.
watch(
    () => scrubPictureTime.value ?? nowPlayingRoster.value?.time ?? heldRoster.value?.time ?? null,
    (time) => handle.value?.focusThumbnails?.(time),
);

/**
 * Whether the roster was shown during this press. Remembered apart from `fingerDown`, because a phone's
 * browser may cancel the pointer when it takes the slider's drag over, and only then report the change:
 * by that time the finger is already "up", but the viewer did hold the roster.
 */
let rosterOpened = false;
/** Whether the video was playing when the frames took over: it plays on after, a paused one stays paused. */
let resumeAfterScrub = false;
function pauseForScrub() {
    if (resumeAfterScrub || !playing.value) return;
    resumeAfterScrub = true;
    handle.value?.pause();
}
function resumeFromScrub() {
    if (!resumeAfterScrub) return;
    resumeAfterScrub = false;
    void handle.value?.play();
}
/** Where the press on the bar began; a tap that stays put seeks without stopping the video. */
let pressX: number | null = null;
function onSeekDown(event: PointerEvent) {
    pressX = event.clientX;
}
/** Looking for a moment in the frames is not watching: the video waits once the finger drags, and plays on when it is let go. */
function onSeekMove(event: PointerEvent) {
    if (pressX === null || !rosterOpened) return;
    if (Math.abs(event.clientX - pressX) > TAP_SLOP_PX) pauseForScrub();
}
watch(
    () => fingerDown.value && heldRoster.value !== null,
    (holding) => {
        if (holding) rosterOpened = true;
    },
);

const seekArea = ref<HTMLElement | null>(null);
const rosterEl = ref<HTMLElement | null>(null);
/** A press anywhere but the bar or the frames puts the pinned frames away. */
function onPressOutsideRoster(event: Event) {
    const target = event.target as Node | null;
    if (target && rosterEl.value?.contains(target)) return;
    if (
        (target && seekArea.value?.contains(target)) ||
        (target as Element | null)?.closest?.(".lmpl-afs-bar, .lmpl-afs-scrubzone")
    ) {
        // The bar takes the video over: a spin left running would seek after it.
        if (rosterSpin.stop()) rosterDrag.value = null;
        return;
    }
    // A press on the picture mid-spin catches the spin there (onPictureDown), as one on the strip does.
    if (rosterSpin.spinning && target && pictureEl.value?.contains(target)) return;
    unpinRoster();
    resumeFromScrub();
}
function unpinRoster() {
    rosterSpin.stop();
    rosterPinned.value = false;
    nowPlayingPin.value = null;
    rosterDrag.value = null;
}
const framesPinned = computed(() => rosterPinned.value || nowPlayingPin.value !== null);
watch(framesPinned, (pinned) => {
    stopTrackingPlayhead();
    if (pinned) {
        document.addEventListener("pointerdown", onPressOutsideRoster, true);
        trackPlayhead();
    } else {
        document.removeEventListener("pointerdown", onPressOutsideRoster, true);
        releasePin();
    }
});
watch(playing, (isPlaying) => {
    if (isPlaying && framesPinned.value && !playheadFrame) trackPlayhead();
});

/**
 * Pinned frames nobody touches while the video plays on are put away: moving them redraws the page every frame. A
 * strip the player holds is its to close, on its own count, which a tap on its bar starts again.
 */
let pinIdleTimer: ReturnType<typeof setTimeout> | undefined;
function unpinIdle() {
    if (!heldByPlayer) unpinRoster();
}
watch(
    () =>
        [
            framesPinned.value,
            playing.value,
            rosterDrag.value,
            fingerDown.value,
            nowPlayingScrub.value,
        ] as const,
    ([pinned, isPlaying, drag, finger, nowPlayingHeld]) => {
        clearTimeout(pinIdleTimer);
        if (pinned && isPlaying && !drag && !finger && !nowPlayingHeld) {
            pinIdleTimer = setTimeout(unpinIdle, TIMELINE_SCRUB_IDLE_MS);
        }
    },
);
onBeforeUnmount(() => clearTimeout(pinIdleTimer));
onBeforeUnmount(() => {
    document.removeEventListener("pointerdown", onPressOutsideRoster, true);
    cancelAnimationFrame(playheadFrame);
});
// Another video, or no picture to show frames over, leaves nothing to keep.
watch([() => item.value?.content._id, expanded, audioMode], () => {
    rosterPinned.value = false;
    nowPlayingPin.value = null;
});
/**
 * What is loaded shows once it reaches past what has played by a visible amount (about 2 px of the
 * bar): a smaller stretch would only be a hairline at the corner of the yellow.
 */
const LOADED_VISIBLE_FRACTION = 0.006;
const loadedShows = computed(() => loaded.value - progress.value > LOADED_VISIBLE_FRACTION);

const videoAngles = computed(
    () => state.value?.angles.filter((angle) => angle.id !== AUDIO_ONLY_ANGLE_ID) ?? [],
);
// What the stream offers is kept, so a download of the sound alone knows offline whether Video exists.
watch(
    () => [state.value?.lifecycle, videoAngles.value.length, engine.value?.playback] as const,
    ([lifecycle, angles, playback]) => {
        const parentId = content.value?.parentId;
        if (parentId && lifecycle === "ready" && !playback) rememberHasVideo(parentId, angles > 0);
    },
);
/** The cameras the now-playing screen offers, by the names the master gives them, with a capital ("Pulpit"). */
const screenAngles = computed(() =>
    videoAngles.value.map((angle) => ({
        id: angle.id,
        label: angle.name
            ? angle.name.charAt(0).toLocaleUpperCase() + angle.name.slice(1)
            : angle.name,
    })),
);
const canSwitch = computed(
    () =>
        !!controller.value &&
        ((!!state.value?.angles.some((angle) => angle.id === AUDIO_ONLY_ANGLE_ID) &&
            videoAngles.value.length > 0) ||
            // A download's master has no sound-only rendering; the platform turns its picture off in place instead.
            (!!handle.value?.canTurnVideoOff && videoAngles.value.length > 0) ||
            // A download of the sound alone: Video is offered, with a warning (or why not, offline) from the platform.
            engine.value?.videoNeedsStream === true),
);

async function showAudio() {
    chosenAudio.value = true;
    await toSound();
}

/** The picture goes and the sound plays on, as the viewer's Audio does. */
async function toSound() {
    // The item was downloaded as sound: that copy plays, rather than the stream's sound.
    if (engine.value?.downloadForSound?.()) {
        videoOffByChoice.value = false;
        return;
    }
    if (audioMode.value) return;
    // The picture goes and the sound plays on: nothing loads, so there is no gap either way, and no picture is fetched.
    if (handle.value?.canTurnVideoOff && state.value?.activeAngleId !== AUDIO_ONLY_ANGLE_ID) {
        videoOffByChoice.value = true;
        handle.value.setVideoOff?.(true);
        return;
    }
    audioRequested.value = true;
    try {
        await controller.value?.setAngle(AUDIO_ONLY_ANGLE_ID);
    } finally {
        audioRequested.value = false;
    }
}

/** Strict plays the sound only: the picture is offered by turning Data Saver down to Light, once the viewer agrees. */
const strictVideoAsk = ref(false);
function requestVideo() {
    if (playbackDataSaverLevel.value === "strict") strictVideoAsk.value = true;
    else void showVideo();
}
function confirmStrictVideo() {
    strictVideoAsk.value = false;
    dataSaverLevel.value = "light";
    void showVideo();
}

/** Video was asked for from the sound angle and has not landed yet. */
const videoPending = ref(false);
async function showVideo() {
    chosenAudio.value = false;
    startingAsAudio.value = false;
    // Data Saver changed while only the sound played: the picture comes back under the cap now in force.
    if (capSyncPending) {
        capSyncPending = false;
        engine.value?.syncDataSaverCap();
    }
    // A download of the sound alone has no picture to turn back on: the stream brings it, whatever turned it off.
    if (engine.value?.streamForVideo?.()) {
        audioRequested.value = false;
        if (videoOffByChoice.value) {
            videoOffByChoice.value = false;
            handle.value?.setVideoOff?.(false);
        }
        if (isNativeApp() && !inlineVideo.value) await handle.value?.enterFullscreen();
        return;
    }
    if (videoOffByChoice.value) {
        videoOffByChoice.value = false;
        handle.value?.setVideoOff?.(false);
        if (isNativeApp() && !inlineVideo.value) await handle.value?.enterFullscreen();
        return;
    }
    const audioPending = audioRequested.value;
    audioRequested.value = false;
    // The player's own return-to-video angle: also right for an item opened as sound, which no camera has played on,
    // and after the audio language changed while only the sound played, which moves it to that language's picture.
    const target =
        videoAngles.value.find((angle) => angle.id === state.value?.videoAngleId)?.id ??
        videoAngles.value.find((angle) => angle.isDefault)?.id ??
        videoAngles.value[0]?.id;
    if ((audioMode.value || audioPending) && target) {
        // The sound plays on, under the cover, until the picture lands (#2702).
        videoPending.value = true;
        try {
            await controller.value?.setAngle(target);
        } finally {
            videoPending.value = false;
        }
    }
    // Where the platform cannot draw the video in the page, the app shows it in its native
    // full-screen; the web shows it in the player.
    if (isNativeApp() && !inlineVideo.value) await handle.value?.enterFullscreen();
}

/**
 * Data Saver changed mid-play. Strict goes to sound exactly as the viewer's own Audio does (without counting as their
 * choice). Data Saver is a 360p cap, never a pinned rendition: Auto stays free beneath it and a quality the viewer
 * picks stands. Where the engine cannot move the cap in place it reloads in place, and in sound waits for the picture
 * to come back, as nothing shows it now.
 */
let capSyncPending = false;
watch(playbackDataSaverLevel, (level, before) => {
    if (!item.value) return;
    if (level === "strict") void toSound();
    if ((level === "off") === (before === "off")) return;
    if (audioMode.value) capSyncPending = true;
    else engine.value?.syncDataSaverCap();
});
watch(
    () => item.value?.content._id,
    () => (capSyncPending = false),
);

/**
 * An item opening as sound where the platform turns the picture off in place: the stream loads as it is with its picture
 * off, so no picture is fetched and Video later comes back with no reload and no gap in the sound.
 */
const soundInPlace = computed(() => startAudio.value && handle.value?.canTurnVideoOff === true);

// The picture's off-switch belongs to the item it was used on; the next one starts as its own mode says.
watch(
    () => item.value?.content._id,
    () => {
        const off = soundInPlace.value;
        if (videoOffByChoice.value === off) return;
        videoOffByChoice.value = off;
        handle.value?.setVideoOff?.(off);
    },
);

// Watch or Listen asked for again on what is already playing: switch to it, as the player's own buttons do.
watch(item, (now, before) => {
    if (now?.audio === undefined || now.content._id !== before?.content._id) return;
    void (now.audio ? showAudio() : requestVideo());
});

/** From the start again, at the end. */
function replay() {
    handle.value?.seek(0);
    void handle.value?.play();
}

function togglePlay() {
    if (playing.value) handle.value?.pause();
    else void handle.value?.play();
}

// From where the bar shows, so presses in a row add up before playback has caught up with the first.
function skip(seconds: number) {
    const target = Math.min(Math.max(shownTime.value + seconds, 0), duration.value || Infinity);
    handle.value?.seek(target, { exact: false });
    holdScrubAt(target);
}

/**
 * Whenever a press does something: chapters to move between, or an item either side in More. Never live; "next" is
 * disabled in the last chapter with nothing after it.
 */
const chapterSkipShown = computed(
    () =>
        (hasChapterSkip(chapters.value) ||
            !!neighbours.value.previous ||
            !!neighbours.value.next) &&
        timeKnown.value &&
        !live.value,
);
const nextChapter = computed(() => nextChapterTime(chapters.value, shownTime.value));

/** Past the last chapter, or back from the very start, the chapter buttons go to the item beside this one in More. */
const neighbours = computed(() =>
    moreNeighbours(playerUpNext.value, autoplay.value?.mode.value === "downloaded"),
);
/** A button that would do nothing is disabled. */
const previousStepUseful = computed(
    () => !!neighbours.value.previous || !inFirstChapter(chapters.value, shownTime.value),
);
const nextStepUseful = computed(() => nextChapter.value !== null || !!neighbours.value.next);
function stepItem(entry: PlayerUpNextItem | undefined) {
    const doc = entry && browseContents.value.find((candidate) => candidate._id === entry.id);
    if (doc) playNext(doc);
}

// From where the bar shows, as the skips, so presses in a row step chapter by chapter.
function skipChapter(step: -1 | 1) {
    if (step === 1 && nextChapter.value === null) return stepItem(neighbours.value.next);
    if (
        step === -1 &&
        neighbours.value.previous &&
        previousLeavesItem(chapters.value, shownTime.value)
    )
        return stepItem(neighbours.value.previous);
    const target =
        step === 1 ? nextChapter.value : previousChapterTime(chapters.value, shownTime.value);
    if (target === null) return;
    handle.value?.seek(target);
    holdScrubAt(target);
}

/** Held until playback arrives (or a while has passed), so the dot does not fall back meanwhile. */
function holdScrubAt(target: number) {
    scrubTime.value = target;
    released = true;
    clearTimeout(scrubTimer);
    scrubTimer = setTimeout(endScrub, SCRUB_HOLD_MS);
}

function seekTo(event: Event) {
    const target = Number((event.target as HTMLInputElement).value);
    handle.value?.seek(target);
    // The video waits only while the finger is down: a tap on the bar is a seek, and playback goes on from there.
    resumeFromScrub();
    fingerDown.value = false;
    // Only a press outside unpins: a second report of the same release (the browser's cancel, then its change) must not.
    if (rosterOpened) {
        if (!rosterPinned.value) pinnedMarkerX.value = heldMarkerX.value;
        rosterPinned.value = true;
    }
    if (rosterPinned.value) anchorPin(target);
    rosterOpened = false;
    holdScrubAt(target);
}

function onRosterDown(event: PointerEvent) {
    const roster = dragRoster.value;
    if (!roster) return;
    (event.currentTarget as HTMLElement | null)?.setPointerCapture?.(event.pointerId);
    pauseForScrub();
    // A press that catches a spin carries on its drag rather than tapping a frame.
    const caught = rosterSpin.press(event.clientX);
    rosterDrag.value = {
        startX: event.clientX,
        lastX: event.clientX,
        time: pinnedTime.value,
        moved: caught,
    };
}
function onRosterMove(event: PointerEvent) {
    const drag = rosterDrag.value;
    const roster = dragRoster.value;
    if (!drag || !roster) return;
    rosterSpin.move(event.clientX);
    // The strip follows the finger one-to-one, at a scale that does not change during the drag.
    const time = drag.time - (event.clientX - drag.lastX) / (roster.tileWidth / roster.step);
    rosterDrag.value = {
        ...drag,
        lastX: event.clientX,
        time: Math.min(Math.max(0, time), Math.max(0, duration.value - 0.001)),
        moved: drag.moved || Math.abs(event.clientX - drag.startX) > TAP_SLOP_PX,
    };
}
/**
 * A sideways drag on the picture itself opens the frames and scrolls them, the slow way through the video,
 * so the bar is not the only way in. A press that stays put, or goes up and down, is not one.
 */
let pictureGesture: { x: number; y: number } | null = null;
function onPictureDown(event: PointerEvent) {
    pictureGesture = null;
    const drag = rosterDrag.value;
    if (drag && rosterSpin.press(event.clientX)) {
        rosterDrag.value = { ...drag, startX: event.clientX, lastX: event.clientX, moved: true };
        return;
    }
    if (audioMode.value || !state.value?.thumbnailsReady || !(duration.value > 0) || live.value)
        return;
    if ((event.target as Element | null)?.closest?.("button, a, input, select, textarea")) return;
    pictureGesture = { x: event.clientX, y: event.clientY };
}
function onPictureMove(event: PointerEvent) {
    if (rosterDrag.value) return onRosterMove(event);
    const start = pictureGesture;
    if (!start) return;
    const dx = event.clientX - start.x;
    if (Math.abs(dx) <= TAP_SLOP_PX || Math.abs(dx) <= Math.abs(event.clientY - start.y)) return;
    pictureGesture = null;
    (event.currentTarget as Element | null)?.setPointerCapture?.(event.pointerId);
    measurePicture();
    pauseForScrub();
    rosterOpened = true;
    rosterPinned.value = true;
    rosterSpin.press(event.clientX);
    rosterDrag.value = {
        startX: event.clientX,
        lastX: event.clientX,
        time: shownTime.value,
        moved: true,
    };
}
function onPictureUp(event: PointerEvent) {
    pictureGesture = null;
    if (rosterDrag.value) onRosterUp(event);
}

function onRosterUp(event: PointerEvent) {
    const drag = rosterDrag.value;
    const roster = dragRoster.value;
    // A phone's browser may cancel a drag it takes over: where the strip had got to is still where the viewer went.
    const lifted = event.type === "pointerup" || (event.type === "pointercancel" && !!drag?.moved);
    if (
        drag &&
        roster &&
        lifted &&
        drag.moved &&
        spinRoster(drag.time, roster.tileWidth / roster.step)
    )
        return;
    rosterDrag.value = null;
    if (!drag || !roster || !lifted) return resumeFromScrub();
    let target = drag.time;
    if (!drag.moved) {
        // A tap: the frame under the finger, read off the strip's own scale.
        const box = rosterEl.value?.getBoundingClientRect();
        target =
            roster.time +
            (event.clientX - (box?.left ?? 0) - roster.markerX) / (roster.tileWidth / roster.step);
        target = Math.min(Math.max(0, target), Math.max(0, duration.value - 0.001));
    }
    commitRoster(target);
}

/** Flicked frames run on from `from` and the video goes where they stop; false when they were not flicked. */
function spinRoster(from: number, pxPerSecond: number): boolean {
    const last = Math.max(0, duration.value - 0.001);
    return rosterSpin.release(
        (offset) => {
            const drag = rosterDrag.value;
            if (!drag) return false;
            const time = Math.min(Math.max(0, from - offset / pxPerSecond), last);
            rosterDrag.value = { ...drag, time };
            return time > 0 && time < last;
        },
        () => {
            const drag = rosterDrag.value;
            rosterDrag.value = null;
            if (drag) commitRoster(drag.time);
        },
    );
}

function commitRoster(target: number) {
    handle.value?.seek(target);
    anchorPin(target);
    holdScrubAt(target);
    resumeFromScrub();
}

const openMenu = ref<"speed" | "language" | "subtitles" | "sleep" | null>(null);
function toggleMenu(menu: "speed" | "language" | "subtitles" | "sleep") {
    openMenu.value = openMenu.value === menu ? null : menu;
}
function pickRate(rate: number) {
    controller.value?.setPlaybackRate(rate);
    openMenu.value = null;
}
function pickTrack(id: string) {
    controller.value?.setAudioTrack(id);
    openMenu.value = null;
}
function pickSubtitles(id: string | null) {
    controller.value?.setSubtitleTrack(id);
    openMenu.value = null;
}
const rateLabel = (rate: number) => `${rate}x`;

/** A wide screen: the player is the card in the corner. */
const desktopQuery = window.matchMedia("(min-width: 1024px)");
const isDesktop = ref(desktopQuery.matches);
/**
 * A phone gets the now-playing screen for sound and picture alike, full screen in portrait; a wide screen keeps
 * the card in the corner.
 */
const nowPlaying = computed(() => !isDesktop.value);

/**
 * A phone's browser turned sideways on a video: a page cannot take the screen without a tap, so the picture fills
 * the window instead, with the player's own controls; turning upright gives the now-playing screen back. Only a touch
 * screen is a phone turned sideways: a computer's or a TV box's window wider than tall keeps the now-playing screen.
 */
const landscapeQuery = window.matchMedia("(orientation: landscape)");
const landscape = ref(landscapeQuery.matches);
const onLandscapeChange = (event: MediaQueryListEvent) => (landscape.value = event.matches);
landscapeQuery.addEventListener("change", onLandscapeChange);
onBeforeUnmount(() => landscapeQuery.removeEventListener("change", onLandscapeChange));
const touchQuery = window.matchMedia("(pointer: coarse)");
const touch = ref(touchQuery.matches);
const onTouchChange = (event: MediaQueryListEvent) => (touch.value = event.matches);
touchQuery.addEventListener("change", onTouchChange);
onBeforeUnmount(() => touchQuery.removeEventListener("change", onTouchChange));
const webFill = computed(
    () =>
        nowPlaying.value &&
        !isNativeApp() &&
        touch.value &&
        landscape.value &&
        expanded.value &&
        !audioMode.value,
);
/**
 * The now-playing screen is what the full player shows on a phone, and on a computer too, as the card in the
 * corner.
 */
const screen = computed(() => nowPlaying.value || expanded.value);
/**
 * Full screen makes the window as wide as the display, which can cross the breakpoint: the layout then swaps
 * and the player is remounted, which drops the full-screen element and ends full screen at once. So the layout
 * holds while the browser is full screen, and follows the window again when it leaves.
 */
const onDesktopChange = (event: MediaQueryListEvent) => {
    if (document.fullscreenElement) return;
    isDesktop.value = event.matches;
};
const syncDesktopAfterFullscreen = () => {
    if (!document.fullscreenElement) isDesktop.value = desktopQuery.matches;
};
desktopQuery.addEventListener("change", onDesktopChange);
document.addEventListener("fullscreenchange", syncDesktopAfterFullscreen);
onBeforeUnmount(() => {
    desktopQuery.removeEventListener("change", onDesktopChange);
    document.removeEventListener("fullscreenchange", syncDesktopAfterFullscreen);
});
/**
 * While reading a post on a phone, once the menu has stepped aside, the bar is a card floating over the page's foot, as
 * the computer's is in its corner: rounded, clear of the edges, its progress line along its foot. It sits low: on an
 * iPhone just above the home indicator rather than its whole band, high enough that its corners clear the screen's
 * rounded ones; elsewhere 6px above the screen's edge or the system bar. With the menu showing it is the bar on the
 * menu.
 */
const floatingCard = computed(
    () =>
        !isDesktop.value &&
        router.currentRoute.value?.name === "content" &&
        mobileChrome.hidden.value,
);
/** The progress line runs under the whole bar, at its foot on a card (a computer's, or a phone's while reading). */
const lineAtFoot = computed(() => isDesktop.value || floatingCard.value);
/** The bar's fill: the post image's colour, or the plain dark bar when it has none. */
const barTint = computed(() => thumbHashTint(content.value));
/** The post image's ThumbHash, drawn over the bar as the now-playing screen's colour. */
const barHash = computed(() => thumbHashOf(content.value));
/** Under the wash (and the strip under the bar, which it does not reach), the wash's average colour. */
const barFill = computed(() => (barTint.value ? { backgroundColor: barTint.value } : {}));
/** The player busy, shown alike in the bar and the full player: the spinner standing in for play. */
const playerBusy = computed(
    () => starting.value || swapping.value || stalled.value || videoPending.value,
);
const barCoverFailed = ref(false);
/** The cover at the bar's left end, for sound and video alike: the post's own, else the app's stand-in, else a note. */
const barCover = computed(() => {
    const artwork = screenArtwork.value;
    if (!artwork) return undefined;
    return barCoverFailed.value ? artwork.fallback : artwork.src;
});
/** Every width of the cover, so the browser can use one it holds when offline, as the page's own pictures do. */
const barCoverSrcset = computed(() =>
    barCoverFailed.value ? undefined : screenArtwork.value?.srcset,
);
watch(
    () => content.value?._id,
    () => (barCoverFailed.value = false),
);

/**
 * The platform draws the minimised player itself. The page's bar stays laid out but unseen and untouchable: its CSS
 * still decides where the bar goes (card or along the foot, riding the menu, clear of the keyboard), its height still
 * keeps the page's content clear, and the platform draws in its place.
 */
const nativeOwnsBar = computed(
    () => !expanded.value && isNativeApp() && handle.value?.nativeMiniPlayer === true,
);
const nativeBar = computed<VideoMiniPlayerBar | null>(() => {
    const shown = content.value;
    if (!nativeOwnsBar.value || !shown) return null;
    const hash = thumbHashOf(shown);
    // A download carries its own cover. Offline, native cannot reach the bucket: the cover goes as data, as on the
    // now-playing screen.
    const cover =
        engine.value?.playback?.artworkUrl ??
        (deviceOnline.value ? barCover.value : (offlineArtwork.value ?? barCover.value));
    return {
        title: shown.title,
        ...(shown.author ? { author: shown.author } : {}),
        ...(cover ? { cover } : {}),
        ...(hash ? { thumbHash: hash } : {}),
        live: live.value,
        card: floatingCard.value,
        lineAtFoot: lineAtFoot.value,
    };
});
const nativeBarTexts = computed(() => ({
    expand: t("media_player.expand"),
    play: t("media_player.play"),
    pause: t("media_player.pause"),
    close: t("media_player.close"),
    loading: t("video_player.loading"),
}));
/** Where the unseen bar is, for the platform to draw in; nothing while the keyboard or a side panel has it away. */
function sendBarFrame() {
    const player = handle.value;
    if (!player?.setMiniPlayerFrame) return;
    const element = bar.value;
    const box =
        nativeOwnsBar.value && element && !keyboardOpen.value && sidePanelsOpen.value === 0
            ? element.getBoundingClientRect()
            : null;
    player.setMiniPlayerFrame(
        box && box.width > 0 && box.height > 0
            ? { x: box.left, y: box.top, width: box.width, height: box.height }
            : null,
    );
}
/** The bar slides with the menu: the platform's follows it frame by frame while it moves. */
const MAX_FOLLOWED_BAR_FRAMES = 60;
let barFollowLeft = 0;
function followBarFrames() {
    const following = barFollowLeft > 0;
    barFollowLeft = MAX_FOLLOWED_BAR_FRAMES;
    if (following) return;
    const step = () => {
        sendBarFrame();
        if (--barFollowLeft > 0) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
}
function stopFollowingBar() {
    barFollowLeft = 0;
    sendBarFrame();
}
watch(
    [nativeBar, nativeBarTexts, handle],
    ([shown, texts], [, , before]) => {
        if (!shown) {
            before?.hideMiniPlayer?.();
            handle.value?.hideMiniPlayer?.();
        } else handle.value?.showMiniPlayer?.(shown, texts);
        void nextTick(sendBarFrame);
    },
    { immediate: true },
);
watch([keyboardOpen, sidePanelsOpen], () => void nextTick(sendBarFrame));
onMounted(() => window.addEventListener("resize", sendBarFrame));
onBeforeUnmount(() => {
    window.removeEventListener("resize", sendBarFrame);
    handle.value?.hideMiniPlayer?.();
});

/** What the viewer did on the platform's bar, which it has done already: the page follows. */
function onMiniPlayerAction(action: VideoMiniPlayerAction) {
    if (action === "expand") expandMediaPlayer();
    else closeMediaPlayer();
}

/** The sound alone wears the cover's colour over the whole player: pale in the light theme, dark in the dark one. */
const wash = computed(() => audioMode.value);

/**
 * The full-screen sound screen: the same component the web player shows, drawn here over the engine in use,
 * so the packaged app has it too. It sits over the whole page and hands back with its chevron or Escape.
 */
const audioFullscreen = ref(false);
const screenEl = ref<HTMLElement | null>(null);
/**
 * In a browser the screen takes the whole display, as a video's full screen does: it asks the browser for
 * it when it opens and gives it back when it closes. Leaving the browser's full screen by its own way (the
 * Escape key) closes the screen. The packaged app has no such request to make: its screen already fills
 * the web view.
 */
watch(audioFullscreen, async (open) => {
    if (isNativeApp()) return;
    if (open) {
        await nextTick();
        try {
            await screenEl.value?.requestFullscreen?.();
        } catch {
            /* refused (no gesture, or the browser has none): the screen still fills the window */
        }
    } else if (document.fullscreenElement && document.fullscreenElement === screenEl.value) {
        void document.exitFullscreen?.().catch(() => undefined);
    }
});
function onDocumentFullscreenChange() {
    if (audioFullscreen.value && screenEl.value && !document.fullscreenElement) {
        audioFullscreen.value = false;
    }
}
document.addEventListener("fullscreenchange", onDocumentFullscreenChange);
onBeforeUnmount(() => {
    document.removeEventListener("fullscreenchange", onDocumentFullscreenChange);
    if (document.fullscreenElement && document.fullscreenElement === screenEl.value) {
        void document.exitFullscreen?.().catch(() => undefined);
    }
});
const playerMessages = usePlayerMessages();
const screenMessages = computed(() => mergeMessages(playerMessages.value));
/** The player is hidden behind the cover with sound alone, so what it would say goes over the cover. */
const coverNotice = computed(() => {
    if (!audioMode.value) return null;
    if (state.value?.lifecycle === "waiting-for-master")
        return { text: screenMessages.value.comingSoon };
    if (state.value?.lifecycle !== "error") return null;
    return {
        text: handle.value?.errorText ?? screenMessages.value.errorGeneric,
        retry: screenMessages.value.retry,
    };
});
const coverBucketId = computed(() => content.value?.parentImageBucketId);
const { bucketBaseUrl: coverBucketBaseUrl } = useBucketInfo(coverBucketId);
/** The post's own cover, with the app's stand-in picture for a post without one or whose cover does not load. */
const screenArtwork = computed(() => {
    const src = content.value ? coverImageUrl(content.value, coverBucketBaseUrl.value) : undefined;
    const srcset = content.value
        ? coverImageSrcset(content.value, coverBucketBaseUrl.value)
        : undefined;
    const sizes = srcset && content.value ? coverImageSizes(content.value) : undefined;
    const fallback = fallbackImageFor(content.value?.parentId);
    if (src)
        return {
            src,
            ...(srcset ? { srcset } : {}),
            ...(sizes ? { sizes } : {}),
            ...(fallback ? { fallback } : {}),
        };
    return fallback ? { src: fallback } : null;
});
/** The cover as data while the device is offline, for the platform's screen; see `offlineCoverDataUrl`. */
const offlineArtwork = ref<string | undefined>(undefined);
watch(
    [
        deviceOnline,
        () => content.value?._id,
        coverBucketBaseUrl,
        () => storedArtworkPath(downloadsService.value, content.value),
    ],
    async ([online, id], before) => {
        // Only another item drops the picture: one kept across a network change shows with no stand-in between.
        if (id !== before?.[1]) offlineArtwork.value = undefined;
        const shown = content.value;
        if (!shown) return;
        // A download's stored picture is read ahead while online, so it is in hand the moment the network goes.
        if (online && !storedArtworkPath(downloadsService.value, shown)) return;
        const made = await offlineCoverDataUrl(
            downloadsService.value,
            shown,
            coverBucketBaseUrl.value,
        );
        if (content.value?._id === shown._id && made) offlineArtwork.value = made;
    },
    { immediate: true },
);
/** The wide picture the player's own poster shows, for the platform's screen while a new item starts. */
const screenPoster = computed(() =>
    content.value ? posterImageUrl(content.value, coverBucketBaseUrl.value) : undefined,
);
/** Over the stage while a new item loads, until its picture draws; a picture drawn behind the page has its own. */
const stagePoster = computed(
    () =>
        !audioMode.value &&
        !inlineHole.value &&
        !pictureDrawn.value &&
        (starting.value || swapping.value || playing.value),
);
const screenChapterIndex = computed(() => chapterIndexAt(chapters.value, currentTime.value));
/** The preview frame at a time, for the chapters' pictures, once the thumbnails are in. */
const chapterThumbnailAt = computed(() =>
    state.value?.thumbnailsReady
        ? (seconds: number) => controller.value?.thumbnailAt(seconds) ?? null
        : undefined,
);
const screenChapterMask = computed(() =>
    chapterMask(chapterSegments(chapters.value, duration.value)),
);
/** The renditions to hold the picture to, tallest first; the player's own choice is the menu's Auto. */
const screenQualities = computed(() =>
    [...(state.value?.qualities ?? [])]
        .sort((a, b) => (b.height ?? 0) - (a.height ?? 0))
        .map((quality) => ({
            id: quality.id,
            label: quality.label,
            height: quality.height,
            bandwidth: quality.bandwidth,
        })),
);
const screenTracks = computed(() =>
    (state.value?.audioTracks ?? []).map((track) => ({
        id: track.id,
        label: track.label,
        lang: track.lang,
    })),
);
// The screen is for the sound alone: back to the picture, or another item, and it closes.
watch([audioMode, () => item.value?.content._id], ([isAudio]) => {
    if (!isAudio) audioFullscreen.value = false;
});

const SLEEP_MINUTES = [5, 10, 15, 30, 45, 60];
const sleepTimer = computed(() => state.value?.sleepTimer ?? null);
/** The length last picked: the running timer keeps only its end, and the platform's menu ticks the length. */
const sleepPickedMinutes = ref<number | null>(null);
watch(sleepTimer, (timer) => {
    if (timer?.kind !== "minutes") sleepPickedMinutes.value = null;
});
function setSleep(option: SleepTimerOption | null) {
    sleepPickedMinutes.value = option?.kind === "minutes" ? option.minutes : null;
    sleepTimerDefault.value = option;
    controller.value?.setSleepTimer(option);
}
/**
 * The viewer's last timer starts again with each listening session: the first time a player (a new one per session)
 * plays sound, unless a timer already runs. Within a session it keeps counting across items, as the player keeps it.
 */
let sleepDefaultAppliedTo: object | null = null;
watch(
    [controller, audioMode] as const,
    ([active, audio]) => {
        if (!active || !audio || sleepDefaultAppliedTo === active) return;
        sleepDefaultAppliedTo = active;
        const option = sleepTimerDefault.value;
        if (!option || state.value?.sleepTimer) return;
        sleepPickedMinutes.value = option.kind === "minutes" ? option.minutes : null;
        active.setSleepTimer(option);
    },
    { immediate: true },
);

// --- the now-playing screen on a phone -----------------------------------------------------------

const nowPlayingHash = computed(() => thumbHashOf(content.value));

const platformChrome = inject(PlatformChromeKey, null);
const soundScreen = computed(() => nowPlaying.value && expanded.value && audioMode.value);
/**
 * Where the platform says when the phone is turned, the sound screen goes to its own full screen then, as a video
 * does, and the pages stay upright. Elsewhere its landscape layout comes by the pages turning with the phone while it
 * is open; everywhere else they stay upright, and the picture turns in its own full screen.
 */
const turnsToFullscreen = !!platformChrome?.onPhoneTurned && !!platformChrome.lockLandscape;
const pagesTurn = computed(() => soundScreen.value && !turnsToFullscreen);
watch(pagesTurn, (allowed) => platformChrome?.setPagesTurn?.(allowed), { immediate: true });
onBeforeUnmount(() => {
    if (pagesTurn.value) platformChrome?.setPagesTurn?.(false);
});

/**
 * The sound screen on a phone can be held in landscape by its own button, since the phone
 * may be upright. It lets go as soon as the player minimises, or audio gives way to video.
 */
const audioLandscapeLocked = ref(false);
/**
 * Upright, the button turns the sound screen sideways; held sideways, the X turns it back. Pages turned by hand have
 * nothing to let go of, so they offer neither: turning back is the way out.
 */
const audioLandscapeTool = computed(
    () =>
        nowPlaying.value &&
        audioMode.value &&
        !!platformChrome?.lockLandscape &&
        (!landscape.value || audioLandscapeLocked.value),
);
/** The phone was last reported on its side, and the X was pressed while it was: no turn counts until it is upright. */
let phoneSideways = false;
let leftWhileSideways = false;
/** Held sideways by its button rather than by a turn: only its X lets go, whatever the phone does. */
let heldByButton = false;
function holdAudioLandscape(byButton: boolean) {
    heldByButton ||= byButton;
    if (audioLandscapeLocked.value) return;
    audioLandscapeLocked.value = true;
    platformChrome?.lockLandscape?.(true);
}
function toggleAudioLandscape() {
    if (!audioLandscapeLocked.value) return holdAudioLandscape(true);
    leftWhileSideways = phoneSideways;
    releaseAudioLandscape();
}
function releaseAudioLandscape() {
    heldByButton = false;
    if (!audioLandscapeLocked.value) return;
    audioLandscapeLocked.value = false;
    platformChrome?.lockLandscape?.(false);
}
watch([expanded, audioMode], ([open, audio]) => {
    if (!open || !audio) releaseAudioLandscape();
});
// Left by the platform's own way (a browser's full screen closed with its back gesture): the lock is let go too.
watch(landscape, (now, before) => {
    if (before && !now) releaseAudioLandscape();
});
onBeforeUnmount(releaseAudioLandscape);
let stopTurns: (() => void) | undefined;
watch(
    soundScreen,
    (open) => {
        stopTurns?.();
        stopTurns = undefined;
        if (!open || !turnsToFullscreen) return;
        stopTurns = platformChrome?.onPhoneTurned?.((sideways) => {
            phoneSideways = sideways;
            if (sideways) {
                if (!leftWhileSideways) holdAudioLandscape(false);
                return;
            }
            leftWhileSideways = false;
            if (!heldByButton) releaseAudioLandscape();
        });
    },
    { immediate: true },
);
onBeforeUnmount(() => stopTurns?.());

/** The screen stays on for video and for sound in full screen; a mini bar or upright sound lets the OS time it out (#2557). */
const playerWake = useScreenWakeHold("player");
const keepScreenOn = computed(
    () =>
        playing.value &&
        (audioMode.value
            ? audioFullscreen.value ||
              (soundScreen.value && (landscape.value || audioLandscapeLocked.value))
            : expanded.value),
);
watch(keepScreenOn, (on) => (on ? playerWake.hold() : playerWake.release()), { immediate: true });
const nowPlayingSubtitle = computed(() =>
    [content.value?.author, publishDate.value].filter(Boolean).join(" · "),
);

// --- the platform's own now-playing screen ---------------------------------------------------------

/**
 * Where the platform draws the expanded screen itself, it covers this one, which stays mounted for its player. The
 * player tells it of an error or a video not yet published, and its panel offers to try again.
 */
const nativeScreen = computed(
    () => screen.value && expanded.value && handle.value?.nativeNowPlaying === true,
);
/**
 * The platform's screen is (or is about to be) the one on the phone: this one is taken out of the page, so it
 * neither shows (also while a closing native screen slides away) nor keeps the web view drawing under it.
 */
const nativeOwnsScreen = computed(
    () => screen.value && isNativeApp() && handle.value?.nativeNowPlaying !== false,
);
/** The lyrics are opened out on this screen (it reports it); a platform's own screen keeps itself on. */
const lyricsShown = ref(false);
/** Someone reading along keeps the screen on in either orientation; paused, it sleeps as it normally would (#2557). */
const lyricsWake = useScreenWakeHold("lyrics");
watch(
    () =>
        playing.value &&
        lyricsShown.value &&
        expanded.value &&
        audioMode.value &&
        !nativeOwnsScreen.value,
    (on) => (on ? lyricsWake.hold() : lyricsWake.release()),
    { immediate: true },
);
watchEffect(() => document.documentElement.classList.toggle("lmc-inline-video", inlineHole.value));
// Under the platform's own screen the page keeps its bars: moving them would re-lay the page out beneath a
// screen that is sliding in, for nothing anyone sees.
watch(
    [expanded, nativeOwnsScreen],
    ([isExpanded, native]) => {
        if (!item.value) return;
        const phone = !window.matchMedia("(min-width: 1024px)").matches;
        mobileChrome.hidden.value = isExpanded && phone && !native;
    },
    { immediate: true },
);
onBeforeUnmount(() => document.documentElement.classList.remove("lmc-inline-video"));
/** The timer as the platform's screen shows it; its length is a guess only when it was set elsewhere. */
const nativeSleep = computed<VideoNowPlayingScreen["sleep"]>(() => {
    const timer = sleepTimer.value;
    if (!timer) return null;
    if (timer.kind === "chapter") return { kind: "chapter" };
    const minutes =
        sleepPickedMinutes.value ?? Math.max(1, Math.round((timer.endsAt - Date.now()) / 60_000));
    return { kind: "minutes", endsAt: timer.endsAt, minutes };
});
const nativeScreenContent = computed<VideoNowPlayingScreen | null>(() => {
    if (!nativeScreen.value || !content.value) return null;
    // Offline, native cannot reach the bucket: the cover goes as data, and the poster falls back to it there.
    const online = deviceOnline.value;
    const artworkUrl =
        engine.value?.playback?.artworkUrl ??
        (online ? screenArtwork.value?.src : offlineArtwork.value);
    return {
        title: content.value.title,
        ...(nowPlayingSubtitle.value ? { subtitle: nowPlayingSubtitle.value } : {}),
        ...(artworkUrl ? { artworkUrl } : {}),
        ...(nowPlayingHash.value ? { thumbHash: nowPlayingHash.value } : {}),
        canRead: canRead.value,
        canSwitch: canSwitch.value,
        audioMode: audioMode.value,
        captionBand: captionBand.value,
        live: live.value,
        ...(online && screenPoster.value ? { posterUrl: screenPoster.value } : {}),
        itemId: content.value._id,
        sleep: nativeSleep.value,
        ...(upNext.value.tags.length ? { upNextTags: upNext.value.tags } : {}),
        ...(upNextTag.value ? { upNextTag: upNextTag.value } : {}),
        dataSaver: playbackDataSaverLevel.value,
        autoplay: autoplayNext.value,
        ...(autoplay.value
            ? {
                  autoplayMode: autoplay.value.mode.value,
                  autoplayModeLocked: autoplay.value.locked.value,
                  autoplayDownloadedCount: downloadedAfter.value,
              }
            : {}),
        ...(nothingNext.value ? { autoplayNothingNext: true } : {}),
        ...(engine.value?.videoNeedsStream
            ? { videoFrom: engine.value.streamOffersVideo ? "stream" : "unavailable" }
            : {}),
        ...(screenDownload.value ? { download: screenDownload.value } : {}),
        ...(playerNotice.value
            ? {
                  notice: {
                      id: playerNotice.value.id,
                      text: playerNotice.value.text,
                      ...(playerNotice.value.action
                          ? { action: playerNotice.value.action.label }
                          : {}),
                      dismissible: true,
                  },
              }
            : {}),
    };
});

// --- downloads on the platform's screen -------------------------------------------------------------

/** Whether the item may be downloaded now, for the download tool. */
const downloadable = computed(() => downloadsProvided.value?.eligibility(() => content.value));

/**
 * The sheet's reading (a handful of small playlists) is done in the background so the sheet opens ready, but only once
 * the item has loaded and settled, then when the phone is idle: it never competes with the video's own start.
 */
const WARM_SHEET_AFTER_MS = 3000;
watch(
    () => {
        const shown = content.value;
        const service = downloadsService.value;
        if (!shown || !service?.warmSheet || !service.network.value.online) return null;
        if (state.value?.lifecycle !== "ready" || starting.value) return null;
        return service.entryFor(shown.parentId) || downloadable.value?.value ? shown : null;
    },
    (shown, _before, onCleanup) => {
        if (!shown) return;
        const timer = setTimeout(() => {
            const warm = () => downloadsService.value?.warmSheet?.(shown);
            if ("requestIdleCallback" in window)
                window.requestIdleCallback(warm, { timeout: 3000 });
            else warm();
        }, WARM_SHEET_AFTER_MS);
        onCleanup(() => clearTimeout(timer));
    },
    { immediate: true },
);
/**
 * The download tool: shown for an item that may be downloaded or has a download. A progress tick that leaves the
 * tool as it was hands back the same object, so the screen is not described again for it.
 */
const screenDownload = computed<VideoNowPlayingDownload | null>((before) => {
    const service = downloadsService.value;
    const shown = content.value;
    // A live stream cannot be downloaded.
    if (!service || !shown || live.value) return null;
    const entry = service.entryFor(shown.parentId);
    if (!entry && !downloadable.value?.value) return null;
    const badge = service.badges.value.get(shown.parentId) ?? { state: "none" as const };
    // A stand-in made from the download alone names no stream.
    const online = service.network.value.online;
    const streams = online && !!mediaSourceFor(shown);
    // Disabled where the sheet could do nothing: its card is out, or nothing is saved and nothing can be fetched.
    const disabled =
        badge.state === "unavailable" ||
        (!entry && (!online || engine.value?.keyUnavailable === true));
    const tool = nowPlayingDownload(
        badge,
        entry ? engine.value?.playingSource : undefined,
        streams,
        disabled,
    );
    return before && JSON.stringify(before) === JSON.stringify(tool) ? before : tool;
});
const downloadTexts = useNowPlayingDownloadTexts();

/**
 * A notice about what plays shows on the platform's screen while it is up, and waits while the expanded player is
 * about to become that screen. Otherwise (minimised included) one without a button is a toast, once; one with a
 * button is a banner whose tap runs it and whose label it shows, up while the notice stands. The downloads' own
 * notices come here too when the screen is up; otherwise they go to the app's notifications.
 */
const noticeBanner = ref<string | undefined>(undefined);
function dropNoticeBanner() {
    const id = noticeBanner.value;
    noticeBanner.value = undefined;
    if (id) useNotificationStore().removeNotification(id);
}
const noticeWaitsForScreen = computed(() => expanded.value && nativeOwnsScreen.value);
watch([playerNotice, nativeScreen, noticeWaitsForScreen], ([notice, onScreen, owns]) => {
    if (notice?.id !== noticeBanner.value || onScreen || owns) dropNoticeBanner();
    if (!notice || onScreen || owns || noticeBanner.value === notice.id) return;
    if (!notice.action) {
        playerNotice.value = null;
        useNotificationStore().addNotification({
            title: notice.text,
            state: "info",
            type: "toast",
        });
        return;
    }
    noticeBanner.value = notice.id;
    useNotificationStore().addNotification({
        id: notice.id,
        title: notice.text,
        description: notice.action.label,
        state: "info",
        type: "banner",
        link: () => actOnPlayerNotice(notice.id),
    });
});
// The viewer closing the banner closes the notice.
watch(
    () => useNotificationStore().notifications.find((n) => n.id === noticeBanner.value)?.id,
    (now, was) => {
        if (was && !now && noticeBanner.value === was) {
            noticeBanner.value = undefined;
            dismissPlayerNotice(String(was));
        }
    },
);
onBeforeUnmount(dropNoticeBanner);
// A notice is about the item it was raised for.
watch(
    () => content.value?._id,
    () => (playerNotice.value = null),
);
watch(
    downloadsProvided,
    (service, _before, onCleanup) => {
        if (!service) return;
        const stop = service.player.onNotice((text) => {
            // One raised while the screen is about to rise waits for it, as the player's own notices do.
            if (!downloadsService.value || (!nativeScreen.value && !noticeWaitsForScreen.value))
                return false;
            showPlayerNotice({ text });
            return true;
        });
        onCleanup(stop);
    },
    { immediate: true },
);
/** The screen's own words; the player adds those it shares with its other controls. */
const nativeScreenTexts = computed<VideoNowPlayingTexts>(() =>
    Object.fromEntries(
        Object.entries({
            minimise: known("media_player.minimise"),
            audio: known("media_player.audio"),
            video: known("media_player.video"),
            playAs: known("media_player.play_as"),
            read: known("media_player.read"),
            live: known("media_player.live"),
            speed: known("media_player.speed"),
            quality: known("video_player.quality_menu"),
            qualityAuto: known("video_player.quality_auto"),
            audioMenu: known("video_player.audio_menu"),
            subtitles: known("video_player.subtitles_menu"),
            subtitlesOff: known("video_player.subtitles_off"),
            lyrics: known("media_player.lyrics"),
            sleepTimer: known("media_player.sleep_timer"),
            sleepOff: known("media_player.sleep_off"),
            playbackSettings: known("media_player.playback_settings"),
            dataSaver: known("media_player.data_saver"),
            dataSaverDefault: playerMessages.value.dataSaverDefault,
            dataSaverOff: known("settings.data_saver.off"),
            dataSaverLight: known("settings.data_saver.light"),
            dataSaverStrict: known("settings.data_saver.strict"),
            autoplay: known("media_player.autoplay"),
            autoplayOn: known("media_player.autoplay_on"),
            autoplayOff: known("media_player.autoplay_off"),
            strictVideoTitle: known("media_player.strict_video_title"),
            strictVideoDescription: known("media_player.strict_video_description"),
            strictVideoConfirm: known("media_player.strict_video_confirm"),
            videoStreamTitle: known("media_player.video_stream_title"),
            videoStreamDescription: known("media_player.video_stream_description"),
            videoStreamConfirm: known("media_player.video_stream_confirm"),
            // The platform fills these in itself, so the placeholders go through as they are.
            sleepMinutes: known("media_player.sleep_minutes", { minutes: "{minutes}" }),
            sleepEndOfChapter: known("media_player.sleep_end_of_chapter"),
            sleepLeft: known("media_player.sleep_left", { minutes: "{minutes}" }),
            browse: known("video_player.browse"),
            chapters: known("media_player.chapters"),
            more: known("media_player.more"),
            closeBrowse: known("video_player.close_browse"),
            pictureInPicture: known("media_player.picture_in_picture"),
            fullscreen: known("media_player.fullscreen"),
            cast: known("media_player.cast"),
            replay: known("media_player.replay"),
            upNext: known("media_player.up_next"),
            playNow: known("media_player.play_now"),
            cancel: known("media_player.cancel"),
            closeScrub: known("media_player.close_frames"),
            camera: known("media_player.view"),
            backToLine: known("media_player.back_to_line"),
            speedLabel: known("media_player.speed_label"),
            sleepLabel: known("media_player.sleep_label"),
            exitFullscreen: known("video_player.exit_fullscreen"),
            allTags: known("media_player.all_tags"),
            noMoreWithTag: known("media_player.no_more_with_tag"),
            filterByTag: known("media_player.filter_by_tag"),
            ...(downloadsService.value ? downloadTexts.value : {}),
        }).filter((entry): entry is [string, string] => entry[1] !== undefined),
    ),
);
let sentNativeScreen = "";
watch(
    [nativeScreenContent, nativeScreenTexts, handle],
    ([shown, texts, player], [, , playerBefore]) => {
        // Another player has shown nothing yet.
        if (player !== playerBefore) sentNativeScreen = "";
        if (!shown) {
            if (sentNativeScreen) handle.value?.hideNowPlaying?.();
            sentNativeScreen = "";
            return;
        }
        const sending = JSON.stringify([shown, texts]);
        if (sending === sentNativeScreen) return;
        sentNativeScreen = sending;
        handle.value?.showNowPlaying?.(shown, texts);
    },
    { immediate: true },
);
onBeforeUnmount(() => {
    if (sentNativeScreen) handle.value?.hideNowPlaying?.();
});

function onNowPlayingAction(action: VideoNowPlayingAction, value?: string) {
    if (action === "minimise") minimiseMediaPlayer();
    else if (action === "read") openArticle();
    else if (action === "audio") void showAudio();
    // The native screen asks first under Strict, as `requestVideo` does here: a `video` that arrives then is confirmed.
    else if (action === "video") {
        if (playbackDataSaverLevel.value === "strict") dataSaverLevel.value = "light";
        void showVideo();
    } else if (action === "sleep") pickNativeSleep(value);
    else if (action === "tag") upNextTag.value = (value || null) as Uuid | null;
    else if (action === "dataSaver") pickDataSaver(value);
    else if (action === "autoplay" && (value === "on" || value === "off"))
        autoplayNext.value = value === "on";
}

/** The pill naming the autoplay mode on the page's own screen; tapped, it switches mode, unless offline forces it. */
const AutoplayModePill = computed(() => downloadsProvided.value?.ui.AutoplayModePill);
const autoplayModeShown = computed(() => autoplay.value?.mode.value);
const autoplayModeLocked = computed(() => autoplay.value?.locked.value === true);
const autoplayModeLabel = computed(() => {
    const mode =
        autoplayModeShown.value === "downloaded"
            ? textOr("downloads.now_playing.autoplay_mode_downloaded", "Downloaded only")
            : textOr("downloads.now_playing.autoplay_mode_all", "All videos");
    return `${textOr("downloads.now_playing.autoplay_mode", "Autoplay plays")}: ${mode}`;
});
function toggleAutoplayMode() {
    autoplay.value?.choose(autoplayModeShown.value === "downloaded" ? "all" : "downloaded");
}

/** A downloads control of the platform's screen that the player left to the page. */
function onDownloadAction(action: VideoDownloadAction) {
    if (
        action.action === "autoplayMode" &&
        (action.value === "all" || action.value === "downloaded")
    )
        autoplay.value?.choose(action.value);
}

/** The quality menu's Data Saver switch overrides Settings for this playback only. */
function pickDataSaver(value: string | undefined) {
    if (value === "off" || value === "light" || value === "strict")
        dataSaverOverride.value = value !== "off";
}

/** The platform's sleep menu: `off`, `chapter`, or the minutes. */
function pickNativeSleep(value: string | undefined) {
    if (value === "off") return setSleep(null);
    if (value === "chapter") return setSleep({ kind: "chapter" });
    const minutes = Number(value);
    if (Number.isFinite(minutes) && minutes > 0) setSleep({ kind: "minutes", minutes });
}

/** With sound alone the subtitles are the lyrics, read from the player where it can. */
const lyrics = computed(() => (audioMode.value ? (handle.value?.subtitleCues ?? []) : []));

/**
 * Subtitles follow the viewer's last choice: left on once, every video and sound opens with them on, in the language
 * they picked when the new one has it, else the post's own, else its first. Applied again for each angle loaded (the
 * sound alone is one), since a native player starts every load with subtitles off.
 */
let automaticId: string | null | undefined;
let tracksKey = "";
let appliedFor: string | undefined;
watch(
    () =>
        [
            `${item.value?.content._id}|${state.value?.activeAngleId ?? ""}`,
            (state.value?.subtitleTracks ?? []).map((t) => t.id).join(),
        ] as const,
    ([id, key]) => {
        if (id !== appliedFor) automaticId = undefined;
        const tracks = state.value?.subtitleTracks ?? [];
        if (
            !key ||
            id === appliedFor ||
            !subtitlePreference.value.on ||
            state.value?.activeSubtitleTrackId
        )
            return;
        const wanted = subtitlePreference.value.lang;
        const pick =
            tracks.find((track) => track.lang === wanted) ??
            tracks.find((track) => track.lang === item.value?.language) ??
            tracks[0]!;
        appliedFor = id;
        automaticId = pick.id;
        controller.value?.setSubtitleTrack(pick.id);
    },
);
/**
 * A change that is not the automatic one above, with the same tracks listed in the same angle, is the viewer's own;
 * a load clearing the subtitles is not.
 */
watch(
    () =>
        [
            state.value?.activeSubtitleTrackId ?? null,
            `${state.value?.activeAngleId ?? ""}|${(state.value?.subtitleTracks ?? []).map((t) => t.id).join()}`,
        ] as const,
    ([active, key]) => {
        const sameTracks = key === tracksKey;
        tracksKey = key;
        if (automaticId !== undefined) {
            const mine = automaticId === active;
            automaticId = undefined;
            if (mine) return;
        }
        if (!sameTracks || !state.value?.subtitleTracks.length) return;
        const lang = state.value?.subtitleTracks.find((track) => track.id === active)?.lang;
        subtitlePreference.value = { on: !!active, lang: lang ?? subtitlePreference.value.lang };
    },
);

/**
 * The screen is drawn down from anywhere on it, its controls included: a press stays its control's until it moves
 * down. The timeline, the strip, the lyrics and what lies over the screen keep their own gestures.
 */
const OWN_GESTURES =
    ".lmpl-afs-bar, .lmpl-afs-roster-slot, .lmpl-afs-lyrics, [role=menu], .lmpl-browse, .lmpl-browse-scrim, input";
function onNowPlayingDragStart(event: PointerEvent) {
    const target = event.target as Element | null;
    if (screenCovered.value || target?.closest?.(OWN_GESTURES)) return;
    onDragStart(event, true);
}
/** The minutes a minutes timer has left, rounded up, so it never says 0 while it runs. */
const sleepMinutesLeft = computed(() =>
    sleepTimer.value?.kind === "minutes"
        ? Math.max(1, Math.ceil((sleepTimer.value.endsAt - Date.now()) / 60_000))
        : null,
);
/**
 * A press outside an open menu closes it and goes on to what it landed on, so another button acts at once; a press on
 * the menu's own button is left to that button, which closes it.
 */
useEventListener(
    document,
    "pointerdown",
    (event: PointerEvent) => {
        if (!openMenu.value || !(event.target instanceof Element)) return;
        if (event.target.closest('[data-test="mediaPlayerMenu"], [aria-expanded="true"]')) return;
        openMenu.value = null;
    },
    { capture: true },
);
function pickSleep(option: SleepTimerOption | null) {
    setSleep(option);
    openMenu.value = null;
}
/** `m:ss`, or `h:mm:ss` past an hour. */
function formatTime(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
    const whole = Math.floor(seconds);
    const h = Math.floor(whole / 3600);
    const m = Math.floor((whole % 3600) / 60);
    const s = String(whole % 60).padStart(2, "0");
    return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

const publishDate = computed(() =>
    content.value?.publishDate
        ? db.toDateTime(content.value.publishDate).toLocaleString(DateTime.DATE_MED)
        : "",
);

// Drawing the top of the player down moves it with the thumb. Let go far enough, or fast enough, and
// it slides away into the bar; short of that it springs back.
const playerDragY = ref(0);
const playerDragging = ref(false);
let dragStartY: number | null = null;
let dragLastY = 0;
let dragLastTime = 0;
let dragSpeed = 0;
/** A press that began on one of the bar's buttons: it is the button's until the thumb moves down. */
let dragFromButton = false;
/** The screen's pull counts from where the finger came down, so it follows the finger from the first move. */
let dragKeepsStart = false;
let followQueued = false;
/**
 * The video the platform draws behind the page follows the page's own motion (a scroll, a transition),
 * which a drag is neither of: a resize is what makes it measure the picture area again.
 */
function nudgeInlineVideo() {
    if (followQueued) return;
    followQueued = true;
    requestAnimationFrame(() => {
        followQueued = false;
        window.dispatchEvent(new Event("resize"));
    });
}
function onDragStart(event: PointerEvent, deferred = false) {
    // The top of the screen is the phone's own pull-down.
    if (event.pointerType !== "mouse" && !swipeMayStartAt(event.clientY, safeAreaTop())) {
        dragStartY = null;
        return;
    }
    dragStartY = event.clientY;
    dragLastY = event.clientY;
    dragLastTime = event.timeStamp;
    dragSpeed = 0;
    // A press on a button stays the button's for a tap: capturing the pointer now would send its click
    // to this handle. The audio and video switch covers most of the bar, so a press there that moves
    // down still draws the player down. `deferred` treats every press so: a tap on the picture is its own.
    dragFromButton =
        deferred ||
        !!(event.target as Element | null)?.closest?.("button, a, input, select, textarea");
    dragKeepsStart = deferred;
    // The rest of the gesture is this handle's, wherever the thumb goes.
    if (!dragFromButton)
        (event.currentTarget as Element | null)?.setPointerCapture?.(event.pointerId);
}
function onDragMove(event: PointerEvent) {
    if (dragStartY === null) return;
    // No button is down any more: the release went elsewhere (the browser leaving full screen, another
    // window), so a hover must not carry on the drag.
    if (event.pointerType === "mouse" && event.buttons === 0) return cancelDrag();
    if (dragFromButton) {
        if (event.clientY - dragStartY <= TAP_SLOP_PX) return;
        // Captured from here on, the release lands on this handle, so the button is not clicked.
        dragFromButton = false;
        if (!dragKeepsStart) {
            dragStartY = event.clientY;
            dragLastY = event.clientY;
        }
        (event.currentTarget as Element | null)?.setPointerCapture?.(event.pointerId);
    }
    // A speed is read over a stretch long enough to mean something: two events a hair apart are not one.
    const elapsed = event.timeStamp - dragLastTime;
    if (elapsed >= MIN_SPEED_SAMPLE_MS) dragSpeed = (event.clientY - dragLastY) / elapsed;
    dragLastY = event.clientY;
    dragLastTime = event.timeStamp;
    playerDragY.value = Math.max(0, event.clientY - dragStartY);
    playerDragging.value = playerDragY.value > 0;
    // Only the platform's own video needs it: on the web a resize every frame re-lays the whole page out.
    if (playerDragging.value && inlineHole.value) nudgeInlineVideo();
}
function onDragEnd() {
    if (dragStartY === null) return;
    if (dragFromButton) {
        dragStartY = null;
        dragFromButton = false;
        return;
    }
    const moved = playerDragY.value;
    const away = letsGo(moved, dragSpeed, sectionEl.value?.offsetHeight || window.innerHeight);
    dragStartY = null;
    playerDragging.value = false;
    playerDragY.value = 0;
    // The inline position goes, and the class takes over: from where the thumb left it, the player
    // slides to the bar or back to its place, by the same transition as any other.
    if (away) minimiseMediaPlayer();
    nudgeInlineVideo();
}
/** A press whose release never arrived: the player springs back where it was, and nothing minimises. */
function cancelDrag() {
    if (dragStartY === null) return;
    dragStartY = null;
    dragFromButton = false;
    const moved = playerDragging.value;
    playerDragging.value = false;
    playerDragY.value = 0;
    if (moved) nudgeInlineVideo();
}
// Leaving the window or full screen takes the release with it.
useEventListener(window, "blur", cancelDrag);
useEventListener(document, "fullscreenchange", cancelDrag);
useEventListener(document, "webkitfullscreenchange", cancelDrag);

/**
 * The bar follows a drag as the native mini player does. Up, the player rises from the bar's top with the pointer
 * and opens past a quarter of the way it has to come, or on a flick up; otherwise it slides back down. Down, the bar
 * follows and fades, and closes the player past 40 % of its height or on a flick down; otherwise it settles back.
 */
const BAR_EXPAND_FRACTION = 0.25;
/** In px per ms (native's 600 dp/s). */
const BAR_EXPAND_FLING = 0.6;
const BAR_CLOSE_FRACTION = 0.4;
/** In px per ms (native's 1000 dp/s). */
const BAR_CLOSE_FLING = 1;
/** Native's mini player slide. */
const BAR_SLIDE_MS = 220;
/** How far the player stands below its place while the bar is pulled up; null when it is not. */
const playerRise = ref<number | null>(null);
const barDown = ref(0);
const barSettling = ref(false);
let barDirection: "up" | "down" | null = null;
let riseFrom = 0;
let riseNaturalTop = 0;
let barSettleTimer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => clearTimeout(barSettleTimer));
function barHeight(): number {
    return bar.value?.offsetHeight || 64;
}
function settleBar(then?: () => void) {
    barSettling.value = true;
    clearTimeout(barSettleTimer);
    barSettleTimer = setTimeout(() => {
        barSettling.value = false;
        then?.();
    }, BAR_SLIDE_MS);
}
/** A click on the bar's own background opens the player too; its controls keep their own clicks. */
function onBarClick(event: MouseEvent) {
    if ((event.target as Element | null)?.closest?.("button, a, [role=status]")) return;
    expandMediaPlayer();
}
const barGesture = createVerticalDrag({
    slop: TAP_SLOP_PX,
    claim: (dy) => {
        barDirection = dy < 0 ? "up" : "down";
        if (barDirection === "up") {
            riseFrom = bar.value?.getBoundingClientRect().top ?? window.innerHeight;
            riseNaturalTop = sectionEl.value?.offsetTop ?? 0;
        }
        clearTimeout(barSettleTimer);
        barSettling.value = false;
        return true;
    },
    move: (dy) => {
        if (barDirection === "up")
            playerRise.value = Math.max(0, riseFrom - riseNaturalTop - Math.max(0, -dy));
        else barDown.value = Math.max(0, dy);
    },
    end: ({ dy, velocity, lifted }) => {
        const direction = barDirection;
        barDirection = null;
        if (direction === "up") {
            const up = Math.max(0, -dy);
            playerRise.value = null;
            if (
                lifted &&
                up > 0 &&
                (up >= riseFrom * BAR_EXPAND_FRACTION || -velocity >= BAR_EXPAND_FLING)
            )
                expandMediaPlayer();
            return;
        }
        const down = Math.max(0, dy);
        if (
            lifted &&
            down > 0 &&
            (down >= barHeight() * BAR_CLOSE_FRACTION || velocity >= BAR_CLOSE_FLING)
        ) {
            barDown.value = barHeight() * 2;
            settleBar(() => {
                barDown.value = 0;
                closeMediaPlayer();
            });
        } else {
            barDown.value = 0;
            settleBar();
        }
    },
});
onBeforeUnmount(() => barGesture.dispose());
/** The bar's own motion under a drag, added to where the page's menu puts it. */
const barDragStyle = computed(() => {
    if (!barDown.value && !barSettling.value) return {};
    return {
        translate: `0 ${barDown.value}px`,
        opacity: String(1 - Math.min(0.8, barDown.value / (barHeight() * 1.5))),
        transition:
            barDown.value && !barSettling.value
                ? "none"
                : `translate ${BAR_SLIDE_MS}ms ${SETTLE_EASING}, opacity ${BAR_SLIDE_MS}ms ${SETTLE_EASING}`,
    };
});

/**
 * While the player is away from its place over the video the platform draws behind the page (drawn down,
 * or on its way back), the page behind it is hidden, and the strip it leaves above the player would show
 * that video's black. The page shows through that strip alone (see main.css), as it will when the player
 * has gone. The strip is as tall as the player is displaced: the pull while the thumb is down, the
 * player's own position as it springs back.
 */
let gapFrame = 0;
function endGap() {
    cancelAnimationFrame(gapFrame);
    document.documentElement.classList.remove("lmc-player-dragging");
}
function followGap() {
    cancelAnimationFrame(gapFrame);
    const step = () => {
        const section = sectionEl.value;
        if (!section || !inlineHole.value) return endGap();
        const gap = playerDragging.value
            ? playerDragY.value
            : Math.max(0, section.getBoundingClientRect().top);
        const root = document.documentElement;
        root.classList.add("lmc-player-dragging");
        root.style.setProperty("--lmc-gap-top", "0px");
        root.style.setProperty("--lmc-gap-bottom", `${Math.max(0, window.innerHeight - gap)}px`);
        if (playerDragging.value || gap > 0.5) gapFrame = requestAnimationFrame(step);
        else endGap();
    };
    step();
}
watch(playerDragging, (dragging) => {
    if (dragging && inlineHole.value) followGap();
});
onBeforeUnmount(endGap);

const { isSearchOpen } = useSearchOverlay();
let lastSubtitleId: string | null = null;
watch(
    () => state.value?.activeSubtitleTrackId,
    (id) => {
        if (id) lastSubtitleId = id;
    },
);
function isBrowserFullscreen() {
    const doc = document as Document & { webkitFullscreenElement?: Element | null };
    return !!(doc.fullscreenElement ?? doc.webkitFullscreenElement);
}
// A phone has no keyboard to speak of, and its player is native.
useMediaPlayerShortcuts(
    () => !isNativeApp() && !!item.value && !!content.value,
    () => isSearchOpen.value || !!document.querySelector('[aria-modal="true"]'),
    {
        togglePlay: () => togglePlay(),
        skip: ({ seconds }) => skip(seconds),
        seekToFraction: ({ fraction }) => {
            if (!(duration.value > 0) || !Number.isFinite(duration.value)) return;
            handle.value?.seek(
                Math.min(fraction * duration.value, Math.max(0, duration.value - 0.001)),
            );
        },
        volume: ({ direction }) => stepVolume(direction),
        toggleMute: () => setMuted(!muted.value),
        toggleFullscreen: () => {
            if (audioMode.value) audioFullscreen.value = !audioFullscreen.value;
            else if (isBrowserFullscreen()) void handle.value?.exitFullscreen();
            else void handle.value?.enterFullscreen();
        },
        toggleSubtitles: () => {
            const tracks = state.value?.subtitleTracks ?? [];
            if (!tracks.length) return;
            if (state.value?.activeSubtitleTrackId)
                return void controller.value?.setSubtitleTrack(null);
            const again = tracks.find((track) => track.id === lastSubtitleId);
            controller.value?.setSubtitleTrack((again ?? tracks[0]).id);
        },
        rate: ({ direction }) => {
            const current = state.value?.playbackRate ?? 1;
            const next =
                direction === 1
                    ? RATES.find((r) => r > current)
                    : [...RATES].reverse().find((r) => r < current);
            if (next !== undefined) controller.value?.setPlaybackRate(next);
        },
        next: () => {
            const next = nextContents.value[0];
            if (!next) return;
            // In full-screen the next video takes the player and carries on there, as choosing it there does.
            if (isBrowserFullscreen()) swapToNext(next._id);
            else playNext(next);
        },
    },
);

function onKeydown(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    // An open sheet is closed first; a second press minimises the player.
    if (sheetTab.value) closeSheet();
    else minimiseMediaPlayer();
}
</script>

<template>
    <template v-if="item && content">
        <section
            role="dialog"
            :aria-label="content.title"
            :inert="!expanded || undefined"
            class="fixed inset-0 z-[60] flex select-none flex-col overflow-hidden transition-transform duration-300 ease-out lg:inset-auto lg:bottom-5 lg:right-5 lg:max-h-[90vh] lg:shadow-2xl lg:shadow-black/20"
            :class="[
                expanded ? 'translate-y-0' : 'pointer-events-none translate-y-[110vh]',
                // The picture follows the card's left corners; at the foot it stops above the progress line, so its
                // corner there is the card's less the line.
                'lg:w-96 lg:rounded-xl',
                // The screen has no height of its own, so on a computer the card is as tall as a phone's screen.
                // `vh` first: older Chromium (a Raspberry Pi's) has no `dvh` and would leave the card 0 px tall.
                screen && expanded
                    ? 'lg:h-[min(46rem,calc(100vh-2.5rem))] lg:supports-[height:100dvh]:h-[min(46rem,calc(100dvh-2.5rem))]'
                    : '',
            ]"
            :style="{
                ...(playerDragging
                    ? { '--tw-translate-y': `${playerDragY}px`, transition: 'none' }
                    : {}),
                // Pulled up from the bar: the player rises with the pointer.
                ...(playerRise !== null
                    ? { '--tw-translate-y': `${playerRise}px`, transition: 'none' }
                    : {}),
                // Hidden under the platform's screen: no slide of its own to composite every frame.
                ...(nativeOwnsScreen ? { transition: 'none' } : {}),
            }"
            ref="sectionEl"
            data-test="mediaPlayer"
            @keydown="onKeydown"
        >
            <!-- A phone: the now-playing screen, for sound and picture alike. The engine plays in its stage. -->
            <div
                v-if="screen"
                class="lmpl-root [&_.lmpl-afs]:touch-none"
                style="position: absolute; inset: 0; width: 100%; height: 100%; aspect-ratio: auto"
                :style="nativeOwnsScreen ? { display: 'none' } : undefined"
                data-test="mediaPlayerNowPlaying"
                @pointerdown="onNowPlayingDragStart"
                @pointermove="onDragMove"
                @pointerup="onDragEnd"
                @pointercancel="onDragEnd"
            >
                <AudioFullscreen
                    @lyrics="lyricsShown = $event"
                    :title="content.title"
                    :subtitle="nowPlayingSubtitle"
                    :artwork="screenArtwork"
                    :thumb-hash="nowPlayingHash"
                    appearance="dark"
                    :stage="audioMode ? 'cover' : 'video'"
                    :fill="webFill"
                    :stage-hole="inlineHole"
                    :stage-aspect="stageAspect"
                    :caption-band="screenCaptionBand"
                    :caption="webCaption"
                    @covered="screenCovered = $event"
                    :exit-label="t('media_player.minimise')"
                    :chapters="chapters"
                    :current-time="currentTime"
                    :duration="duration"
                    :buffered-end="state?.bufferedEnd ?? 0"
                    :playing="playing"
                    :busy="playerBusy"
                    :live="live"
                    :chapter-index="screenChapterIndex"
                    :playback-rate="state?.playbackRate ?? 1"
                    :qualities="screenQualities"
                    :active-quality-id="state?.activeQualityId ?? 'auto'"
                    :playing-height="handle?.playingHeight"
                    :playing-bandwidth="handle?.playingBandwidth"
                    :audio-tracks="screenTracks"
                    :active-audio-track-id="state?.activeAudioTrackId ?? null"
                    :sleep-timer="sleepTimer"
                    :sleep-minutes="sleepPickedMinutes"
                    :data-saver="playbackDataSaverLevel"
                    :autoplay="autoplayNext"
                    :angles="screenAngles"
                    :active-angle-id="state?.activeAngleId ?? null"
                    :ended="expanded && !!state?.ended"
                    :next-up="nextUp[0] ?? null"
                    :has-browse="tabs.length > 0"
                    :up-next="browseUpNext"
                    chapters-sheet
                    :skip-back-seconds="SKIP_SECONDS"
                    :skip-forward-seconds="SKIP_SECONDS"
                    :chapter-mask="screenChapterMask"
                    :thumbnail-at="chapterThumbnailAt"
                    :host-strip="audioMode ? soundStrip : undefined"
                    :messages="screenMessages"
                    :cover-notice="coverNotice"
                    @retry="handle?.retry?.()"
                    :subtitle-tracks="state?.subtitleTracks ?? []"
                    :active-subtitle-track-id="state?.activeSubtitleTrackId ?? null"
                    :can-picture-in-picture="!!handle?.canPictureInPicture"
                    :fullscreen-tool="(isDesktop && audioMode) || audioLandscapeTool"
                    :fullscreen-active="audioLandscapeLocked"
                    :lyrics="lyrics"
                    @exit="minimiseMediaPlayer"
                    @toggle-play="togglePlay"
                    @replay="replay"
                    @play="handle?.play()"
                    @pause="handle?.pause()"
                    @seek="(time, options) => handle?.seek(time, options)"
                    @seek-chapter="(chapter: Chapter) => handle?.seek(chapter.startTime)"
                    @upnextselect="
                        (id) => {
                            const next = browseContents.find((doc) => doc._id === id);
                            if (next) playNext(next);
                        }
                    "
                    @rate="(rate) => controller?.setPlaybackRate(rate)"
                    @audio-track="(id: string) => controller?.setAudioTrack(id)"
                    @quality="(id) => controller?.setQuality(id)"
                    @sleep="setSleep"
                    @data-saver="pickDataSaver"
                    @autoplay="autoplayNext = $event"
                    @angle="(id: string) => controller?.setAngle(id)"
                    @subtitle-track="(id: string | null) => controller?.setSubtitleTrack(id)"
                    @picture-in-picture="handle?.startPictureInPicture?.()"
                    @fullscreen="
                        !audioMode
                            ? handle?.enterFullscreen()
                            : nowPlaying
                              ? toggleAudioLandscape()
                              : (audioFullscreen = true)
                    "
                    @stagechange="nudgeInlineVideo"
                    @scrub="onNowPlayingScrub"
                >
                    <template v-if="AutoplayModePill && autoplayModeShown" #autoplay-mode>
                        <button
                            type="button"
                            class="flex min-h-[44px] items-center self-center disabled:opacity-60"
                            :aria-label="autoplayModeLabel"
                            :disabled="autoplayModeLocked"
                            data-test="mediaPlayerAutoplayMode"
                            @click="toggleAutoplayMode"
                        >
                            <component :is="AutoplayModePill" :mode="autoplayModeShown" />
                        </button>
                    </template>
                    <template v-if="nowPlayingStrip && !overlayHoldsStrip" #roster>
                        <ScrubRoster
                            v-if="nowPlayingRoster"
                            :tiles="nowPlayingRoster.tiles"
                            :wave-bars="nowPlayingRoster.waveBars"
                            :wash="nowPlayingRoster.wash"
                            :tile-width="nowPlayingRoster.tileWidth"
                            :height="nowPlayingRoster.height"
                            :marker-x="nowPlayingRoster.markerX"
                            :bottom="nowPlayingRoster.bottom"
                            :left="nowPlayingRoster.left"
                            :strip-width="nowPlayingRoster.width"
                            interactive
                            :ref="(el) => (rosterEl = ((el as any)?.$el as HTMLElement) ?? null)"
                            data-test="mediaPlayerNowPlayingRoster"
                            @pointerdown.stop="onRosterDown"
                            @pointermove.stop="onRosterMove"
                            @pointerup.stop="onRosterUp"
                            @pointercancel.stop="onRosterUp"
                        />
                        <button
                            type="button"
                            class="lmpl-afs-stripclose"
                            :style="{
                                '--lmpl-strip-top-from-bottom': `${nowPlayingStrip.bottom + nowPlayingStrip.height}px`,
                                ...(nowPlayingRoster?.left
                                    ? {
                                          right: 'auto',
                                          left: `${nowPlayingRoster.left + nowPlayingRoster.width - 40}px`,
                                      }
                                    : {}),
                            }"
                            :aria-label="known('media_player.close_frames') ?? 'Close the frames'"
                            data-test="mediaPlayerStripClose"
                        >
                            <svg
                                viewBox="0 0 24 24"
                                width="18"
                                height="18"
                                fill="none"
                                stroke="currentColor"
                                stroke-width="2.2"
                                stroke-linecap="round"
                                aria-hidden="true"
                            >
                                <path d="M6 6l12 12M18 6L6 18" />
                            </svg>
                        </button>
                    </template>
                    <template v-if="canRead" #under-title>
                        <button
                            type="button"
                            class="lmpl-afs-pill"
                            data-test="mediaPlayerReadArticle"
                            @click="openArticle"
                        >
                            <BookOpenIcon aria-hidden="true" />
                            {{ t("media_player.read") }}
                        </button>
                    </template>
                    <template #audio-tool>
                        <MediaPlayerVolume
                            v-if="volumeCardWanted"
                            :muted="muted"
                            :volume="volume"
                            @mute="setMuted"
                            @volume="setVolume"
                            @step="stepVolume"
                        />
                        <AppPromoSlot placement="player-download" />
                    </template>
                    <template #top-end>
                        <button
                            v-if="handle?.airPlayAvailable || handle?.castAvailable"
                            type="button"
                            class="lmpl-afs-iconbtn"
                            :aria-label="t(isMac ? 'media_player.airplay' : 'media_player.cast')"
                            data-test="mediaPlayerNowPlayingCast"
                            @click="
                                handle?.airPlayAvailable
                                    ? handle.showAirPlayPicker?.()
                                    : handle?.showCastPicker?.()
                            "
                        >
                            <PlayerIcon
                                :name="isMac ? 'airplay' : 'cast'"
                                class="h-[22px] w-[22px]"
                            />
                        </button>
                        <div
                            v-if="canSwitch"
                            role="group"
                            :aria-label="t('media_player.play_as')"
                            class="flex min-w-0 rounded-full bg-white/10 p-1"
                        >
                            <button
                                type="button"
                                class="flex h-8 min-w-0 items-center gap-1.5 rounded-full px-3 text-sm font-semibold"
                                :class="audioMode ? 'bg-white text-zinc-900' : 'text-white/75'"
                                :aria-pressed="audioMode"
                                data-test="mediaPlayerAudio"
                                @click="showAudio"
                            >
                                <MusicalNoteIcon class="h-4 w-4" />
                                <span class="truncate">{{ t("media_player.audio") }}</span>
                            </button>
                            <button
                                type="button"
                                class="flex h-8 min-w-0 items-center gap-1.5 rounded-full px-3 text-sm font-semibold"
                                :class="!audioMode ? 'bg-white text-zinc-900' : 'text-white/75'"
                                :aria-pressed="!audioMode"
                                data-test="mediaPlayerVideo"
                                @click="requestVideo"
                            >
                                <FilmIcon class="h-4 w-4" />
                                <span class="truncate">{{ t("media_player.video") }}</span>
                            </button>
                        </div>
                    </template>
                    <template #stage>
                        <div id="lmp-engine-screen" class="contents" />
                        <div
                            v-if="stagePoster"
                            class="pointer-events-none absolute inset-0 bg-black"
                            data-test="mediaPlayerStagePoster"
                        >
                            <LImage
                                :image="content.parentImageData"
                                :content-parent-id="content.parentId"
                                :parent-image-bucket-id="content.parentImageBucketId"
                                aspectRatio="video"
                                size="post"
                                :rounded="false"
                                class="h-full w-full object-cover"
                            />
                        </div>
                        <div v-if="scrubPictureCue" class="absolute inset-0 z-[1]">
                            <ScrubPicture
                                :cue="scrubPictureCue"
                                data-test="mediaPlayerScrubPicture"
                            />
                        </div>
                    </template>
                </AudioFullscreen>
            </div>

            <!-- The cover, blurred and saturated, behind every part, under a scrim to keep the text readable. -->
            <div
                v-if="!screen && wash"
                class="pointer-events-none absolute inset-0 -z-10 overflow-hidden bg-amber-50 dark:bg-slate-900"
                aria-hidden="true"
                data-test="mediaPlayerWash"
            >
                <div class="absolute -inset-[20%] opacity-70 blur-3xl saturate-150 dark:opacity-60">
                    <LImage
                        :image="content.parentImageData"
                        :content-parent-id="content.parentId"
                        :parent-image-bucket-id="content.parentImageBucketId"
                        aspectRatio="square"
                        size="post"
                        :rounded="false"
                    />
                </div>
                <div class="absolute inset-0 bg-white/45 dark:bg-slate-900/65" />
            </div>
            <div
                v-if="!screen"
                class="flex-none touch-none bg-amber-50 dark:bg-slate-800 max-lg:pt-[env(safe-area-inset-top)]"
                :class="{ '!bg-transparent': wash }"
                data-test="mediaPlayerHandle"
                @pointerdown="onDragStart"
                @pointermove="onDragMove"
                @pointerup="onDragEnd"
                @pointercancel="onDragEnd"
            >
                <!-- The grabber sits in the row's top padding, which matches the bottom one, so the row's
                     buttons are in the middle of the bar rather than pushed down under the grabber. -->
                <div
                    class="relative flex items-center justify-between px-4 py-5 lg:py-3 [@media(max-height:840px)]:py-4"
                >
                    <div
                        class="pointer-events-none absolute inset-x-0 top-2 flex justify-center lg:hidden [@media(max-height:840px)]:top-1.5"
                        aria-hidden="true"
                    >
                        <div
                            class="h-1.5 w-32 rounded-full bg-zinc-400 opacity-50 dark:bg-slate-400"
                        />
                    </div>
                    <button
                        type="button"
                        class="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full active:bg-black/10 dark:active:bg-white/10 [@media(hover:hover)]:hover:bg-black/10 dark:[@media(hover:hover)]:hover:bg-white/10"
                        :aria-label="t('media_player.minimise')"
                        data-test="mediaPlayerMinimise"
                        @click="minimiseMediaPlayer"
                    >
                        <ChevronDownIcon class="h-8 w-8 text-zinc-500 dark:text-slate-400" />
                    </button>

                    <div
                        v-if="canSwitch"
                        role="group"
                        :aria-label="t('media_player.play_as')"
                        class="flex min-w-0 rounded-full bg-zinc-500/15 p-1"
                    >
                        <button
                            type="button"
                            class="flex h-9 min-w-0 items-center gap-1.5 rounded-full px-4 text-sm font-semibold"
                            :class="
                                audioMode
                                    ? 'bg-zinc-700 text-white dark:bg-slate-200 dark:text-slate-900'
                                    : 'text-zinc-600 dark:text-slate-300'
                            "
                            :aria-pressed="audioMode"
                            data-test="mediaPlayerAudio"
                            @click="showAudio"
                        >
                            <MusicalNoteIcon class="h-4 w-4" />
                            <span class="truncate">{{ t("media_player.audio") }}</span>
                        </button>
                        <button
                            type="button"
                            class="flex h-9 min-w-0 items-center gap-1.5 rounded-full px-4 text-sm font-semibold"
                            :class="
                                !audioMode
                                    ? 'bg-zinc-700 text-white dark:bg-slate-200 dark:text-slate-900'
                                    : 'text-zinc-600 dark:text-slate-300'
                            "
                            :aria-pressed="!audioMode"
                            data-test="mediaPlayerVideo"
                            @click="requestVideo"
                        >
                            <FilmIcon class="h-4 w-4" />
                            <span class="truncate">{{ t("media_player.video") }}</span>
                        </button>
                    </div>

                    <button
                        type="button"
                        class="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full active:bg-black/10 dark:active:bg-white/10 [@media(hover:hover)]:hover:bg-black/10 dark:[@media(hover:hover)]:hover:bg-white/10"
                        :aria-label="t('media_player.close')"
                        data-test="mediaPlayerClose"
                        @click="closeMediaPlayer"
                    >
                        <XMarkIcon class="h-7 w-7 text-zinc-500 dark:text-slate-400" />
                    </button>
                </div>
            </div>

            <div
                v-if="!screen"
                ref="pictureEl"
                data-test="mediaPlayerPicture"
                class="relative w-full flex-none touch-pan-y"
                :class="
                    audioMode
                        ? 'overflow-hidden py-4 lg:aspect-video lg:py-0'
                        : ['aspect-video', inlineHole ? 'bg-transparent' : 'bg-black']
                "
                @pointerdown="onPictureDown"
                @pointermove="onPictureMove"
                @pointerup="onPictureUp"
                @pointercancel="onPictureUp"
            >
                <div v-show="!audioMode" class="absolute inset-0">
                    <div id="lmp-engine-card" class="contents" />
                </div>

                <!-- The frames around the dot while it is dragged, over the foot of the picture as in
                     full-screen; the picture is as wide as the bar's row, so one marker position serves both. -->
                <div
                    v-if="heldRoster"
                    ref="rosterEl"
                    class="absolute inset-x-0 bottom-0 z-10"
                    :class="rosterPinned ? 'pointer-events-auto touch-none' : 'pointer-events-none'"
                    :style="{ height: `${rosterHeight}px` }"
                    data-test="mediaPlayerRoster"
                    @pointerdown.stop="rosterPinned && onRosterDown($event)"
                    @pointermove.stop="rosterPinned && onRosterMove($event)"
                    @pointerup.stop="rosterPinned && onRosterUp($event)"
                    @pointercancel.stop="rosterPinned && onRosterUp($event)"
                >
                    <ScrubRoster
                        :tiles="heldRoster.tiles"
                        :wave-bars="heldRoster.waveBars"
                        :wash="heldRoster.wash"
                        :tile-width="heldRoster.tileWidth"
                        :height="rosterHeight"
                        :marker-x="heldRoster.markerX"
                        :bottom="0"
                    />
                </div>

                <div
                    v-if="starting && !audioMode"
                    class="pointer-events-none absolute inset-0 bg-black"
                    data-test="mediaPlayerPoster"
                >
                    <LImage
                        :image="content.parentImageData"
                        :content-parent-id="content.parentId"
                        :parent-image-bucket-id="content.parentImageBucketId"
                        aspectRatio="video"
                        size="post"
                        :rounded="false"
                        class="h-full w-full object-cover opacity-70"
                    />
                </div>

                <div
                    v-if="audioMode"
                    class="relative flex w-full items-center justify-center lg:h-full"
                    data-test="mediaPlayerArtwork"
                >
                    <!-- On a wide screen the band is the picture's own height (16:9), so the card is as tall in the sound
                         alone as with the video, and the cover fits it. -->
                    <div
                        class="relative w-[min(66%,236px,26svh)] lg:aspect-square lg:h-[calc(100%-2rem)] lg:w-auto"
                    >
                        <div class="relative overflow-hidden rounded-xl shadow-xl">
                            <LImage
                                :image="content.parentImageData"
                                :content-parent-id="content.parentId"
                                :parent-image-bucket-id="content.parentImageBucketId"
                                aspectRatio="square"
                                size="post"
                                :rounded="false"
                            />
                        </div>
                    </div>
                </div>
            </div>

            <!-- Nothing here scrolls: the room between the parts gives way on a short screen, and the sheets
                 (Chapters, Up next) scroll inside themselves. Nothing is clipped either: the menus open
                 upward over the picture. -->
            <div
                v-if="!screen"
                class="flex min-h-0 flex-1 flex-col overflow-visible bg-amber-50 dark:bg-slate-800"
                :class="{ '!bg-transparent': wash }"
                data-test="mediaPlayerScroll"
            >
                <div class="max-h-10 min-h-0 flex-shrink flex-grow basis-6" aria-hidden="true" />
                <div class="flex-none space-y-1 px-6 text-center">
                    <span
                        v-if="content.author"
                        class="block truncate text-xs font-semibold uppercase tracking-[0.1rem] text-yellow-600"
                        >{{ content.author }}</span
                    >
                    <span
                        class="block truncate text-lg font-bold text-zinc-600 dark:text-slate-300"
                        >{{ content.title }}</span
                    >
                    <span
                        v-if="publishDate"
                        class="block truncate text-xs font-semibold text-zinc-400"
                        >{{ publishDate }}</span
                    >
                </div>

                <template v-if="state">
                    <div
                        class="max-h-10 min-h-0 flex-shrink flex-grow basis-8"
                        aria-hidden="true"
                    />
                    <div
                        class="relative flex flex-none flex-wrap items-center justify-center gap-y-2 px-3"
                        data-test="mediaPlayerControls"
                        :class="[
                            // Nothing to press yet: out of sight, but keeping its room, so the page does not move.
                            { invisible: starting },
                            // A seventh button: tighter, so the row still fits a 390 pt phone.
                            handle?.airPlayAvailable ? 'gap-1 md:gap-2' : 'gap-2 md:gap-3',
                        ]"
                    >
                        <div v-if="state.audioTracks.length > 1" class="relative flex-shrink-0">
                            <button
                                type="button"
                                class="relative flex h-10 w-10 items-center justify-center rounded-full border border-zinc-500/35 text-zinc-600 after:absolute after:-inset-0.5 after:content-[''] dark:text-slate-300 min-[420px]:h-11 min-[420px]:w-11 min-[420px]:after:inset-0 md:h-12 md:w-12"
                                :aria-label="t('media_player.language')"
                                :aria-expanded="openMenu === 'language'"
                                @click="toggleMenu('language')"
                            >
                                <PlayerIcon name="language" class="h-5 w-5 md:h-6 md:w-6" />
                            </button>
                            <MediaPlayerMenu
                                v-if="openMenu === 'language'"
                                :title="t('media_player.language')"
                            >
                                <MediaPlayerMenuItem
                                    v-for="track in state.audioTracks"
                                    :key="track.id"
                                    :label="track.label"
                                    :selected="track.id === state.activeAudioTrackId"
                                    @pick="pickTrack(track.id)"
                                />
                            </MediaPlayerMenu>
                        </div>
                        <div v-if="!live && timeKnown" class="relative flex-shrink-0">
                            <button
                                type="button"
                                class="relative flex h-10 items-center justify-center rounded-full border border-zinc-500/35 text-sm font-semibold text-zinc-600 after:absolute after:-inset-0.5 after:content-[''] dark:text-slate-300 min-[420px]:h-11 min-[420px]:after:inset-0 md:h-12"
                                :class="
                                    state.playbackRate === 1
                                        ? 'w-10 min-[420px]:w-11 md:w-12'
                                        : 'px-2 md:px-3'
                                "
                                :aria-label="t('media_player.speed')"
                                :aria-description="rateLabel(state.playbackRate)"
                                :aria-expanded="openMenu === 'speed'"
                                @click="toggleMenu('speed')"
                            >
                                <span class="flex items-center gap-1.5">
                                    <PlayerIcon name="speed" class="h-5 w-5 md:h-6 md:w-6" />
                                    <!-- The rate is said only when it is not the normal one: a settled choice needs no label. -->
                                    <template v-if="state.playbackRate !== 1">{{
                                        rateLabel(state.playbackRate)
                                    }}</template>
                                </span>
                            </button>
                            <MediaPlayerMenu
                                v-if="openMenu === 'speed'"
                                :title="t('media_player.speed')"
                            >
                                <MediaPlayerMenuItem
                                    v-for="rate in [...RATES].reverse()"
                                    :key="rate"
                                    :label="rateLabel(rate)"
                                    :selected="rate === state.playbackRate"
                                    @pick="pickRate(rate)"
                                />
                            </MediaPlayerMenu>
                        </div>
                        <div v-if="audioMode" class="relative flex-shrink-0">
                            <button
                                type="button"
                                class="relative flex h-10 items-center justify-center gap-1.5 rounded-full border border-zinc-500/35 text-sm font-semibold text-zinc-600 after:absolute after:-inset-0.5 after:content-[''] dark:text-slate-300 min-[420px]:h-11 min-[420px]:after:inset-0 md:h-12"
                                :class="[
                                    sleepTimer
                                        ? 'px-2 text-yellow-700 dark:text-yellow-400'
                                        : 'w-10 min-[420px]:w-11 md:w-12',
                                    { 'bg-zinc-500/15': sleepTimer },
                                ]"
                                :aria-label="t('media_player.sleep_timer')"
                                :aria-expanded="openMenu === 'sleep'"
                                data-test="mediaPlayerSleep"
                                @click="toggleMenu('sleep')"
                            >
                                <MoonIcon class="h-5 w-5 md:h-6 md:w-6" />
                                <span
                                    v-if="sleepMinutesLeft !== null"
                                    data-test="mediaPlayerSleepCaption"
                                    >{{
                                        t("media_player.sleep_left", { minutes: sleepMinutesLeft })
                                    }}</span
                                >
                                <span v-else-if="sleepTimer" data-test="mediaPlayerSleepCaption">{{
                                    t("media_player.sleep_end_of_chapter")
                                }}</span>
                            </button>
                            <MediaPlayerMenu
                                v-if="openMenu === 'sleep'"
                                :title="t('media_player.sleep_timer')"
                            >
                                <MediaPlayerMenuItem
                                    :label="t('media_player.sleep_off')"
                                    :selected="!sleepTimer"
                                    data-test="mediaPlayerSleepOff"
                                    @pick="pickSleep(null)"
                                />
                                <MediaPlayerMenuItem
                                    v-for="minutes in SLEEP_MINUTES"
                                    :key="minutes"
                                    :label="t('media_player.sleep_minutes', { minutes })"
                                    :selected="
                                        sleepTimer?.kind === 'minutes' &&
                                        sleepMinutesLeft !== null &&
                                        Math.abs(sleepMinutesLeft - minutes) < 1
                                    "
                                    :data-test="`mediaPlayerSleep${minutes}`"
                                    @pick="pickSleep({ kind: 'minutes', minutes })"
                                />
                                <MediaPlayerMenuItem
                                    v-if="chapters.length"
                                    :label="t('media_player.sleep_end_of_chapter')"
                                    :selected="sleepTimer?.kind === 'chapter'"
                                    data-test="mediaPlayerSleepChapter"
                                    @pick="pickSleep({ kind: 'chapter' })"
                                />
                            </MediaPlayerMenu>
                        </div>
                        <template v-if="!audioMode">
                            <div
                                v-if="state.subtitleTracks.length > 0"
                                class="relative flex-shrink-0"
                            >
                                <button
                                    type="button"
                                    class="flex h-11 w-11 items-center justify-center rounded-full border border-zinc-500/35 text-zinc-600 disabled:opacity-40 dark:text-slate-300"
                                    :class="{ 'bg-zinc-500/15': state.activeSubtitleTrackId }"
                                    :aria-label="t('media_player.subtitles')"
                                    :aria-expanded="openMenu === 'subtitles'"
                                    data-test="mediaPlayerSubtitles"
                                    @click="toggleMenu('subtitles')"
                                >
                                    <PlayerIcon
                                        :name="
                                            state.activeSubtitleTrackId ? 'captionsOn' : 'captions'
                                        "
                                        class="h-5 w-5 md:h-6 md:w-6"
                                    />
                                </button>
                                <MediaPlayerMenu
                                    v-if="openMenu === 'subtitles'"
                                    :title="t('media_player.subtitles')"
                                >
                                    <MediaPlayerMenuItem
                                        :label="t('media_player.subtitles_off')"
                                        :selected="!state.activeSubtitleTrackId"
                                        @pick="pickSubtitles(null)"
                                    />
                                    <MediaPlayerMenuItem
                                        v-for="track in state.subtitleTracks"
                                        :key="track.id"
                                        :label="track.label"
                                        :selected="track.id === state.activeSubtitleTrackId"
                                        @pick="pickSubtitles(track.id)"
                                    />
                                </MediaPlayerMenu>
                            </div>

                            <button
                                v-if="handle?.canPictureInPicture"
                                type="button"
                                class="relative flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full border border-zinc-500/35 text-zinc-600 after:absolute after:-inset-0.5 after:content-[''] disabled:opacity-40 dark:text-slate-300 min-[420px]:h-11 min-[420px]:w-11 min-[420px]:after:inset-0 md:h-12 md:w-12"
                                :aria-label="t('media_player.picture_in_picture')"
                                data-test="mediaPlayerPictureInPicture"
                                @click="handle?.startPictureInPicture?.()"
                            >
                                <PlayerIcon name="pip" class="h-5 w-5 md:h-6 md:w-6" />
                            </button>
                        </template>
                        <button
                            v-if="handle?.airPlayAvailable"
                            type="button"
                            class="relative flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full border border-zinc-500/35 text-zinc-600 after:absolute after:-inset-0.5 after:content-[''] dark:text-slate-300 min-[420px]:h-11 min-[420px]:w-11 min-[420px]:after:inset-0 md:h-12 md:w-12"
                            :class="{
                                'bg-zinc-500/15 text-yellow-700 dark:text-yellow-400':
                                    handle?.airPlayActive,
                            }"
                            :aria-label="t(isMac ? 'media_player.airplay' : 'media_player.cast')"
                            :aria-pressed="handle?.airPlayActive === true"
                            data-test="mediaPlayerAirPlay"
                            @click="handle?.showAirPlayPicker?.()"
                        >
                            <PlayerIcon
                                :name="isMac ? 'airplay' : 'cast'"
                                class="h-5 w-5 md:h-6 md:w-6"
                            />
                        </button>
                        <button
                            v-if="handle?.canMute"
                            type="button"
                            class="relative flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full border border-zinc-500/35 text-zinc-600 after:absolute after:-inset-0.5 after:content-[''] disabled:opacity-40 dark:text-slate-300 min-[420px]:h-11 min-[420px]:w-11 min-[420px]:after:inset-0 md:h-12 md:w-12"
                            :aria-label="muted ? t('media_player.unmute') : t('media_player.mute')"
                            :aria-pressed="muted"
                            data-test="mediaPlayerMute"
                            @click="setMuted(!muted)"
                        >
                            <PlayerIcon
                                :name="muted ? 'volumeOff' : 'volumeHigh'"
                                class="h-5 w-5 md:h-6 md:w-6"
                            />
                        </button>
                        <button
                            type="button"
                            class="relative flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full border border-zinc-500/35 text-zinc-600 after:absolute after:-inset-0.5 after:content-[''] dark:text-slate-300 min-[420px]:h-11 min-[420px]:w-11 min-[420px]:after:inset-0 md:h-12 md:w-12"
                            :aria-label="t('media_player.fullscreen')"
                            data-test="mediaPlayerFullscreen"
                            @click="
                                audioMode ? (audioFullscreen = true) : handle?.enterFullscreen()
                            "
                        >
                            <PlayerIcon name="fullscreenEnter" class="h-5 w-5 md:h-6 md:w-6" />
                        </button>
                    </div>

                    <!-- Inset from the screen edge on purpose: a thumb at either end of the bar would sit
                         where Android's back gesture and iOS's edge swipe are read, and a drag to the
                         end would navigate away instead of seeking. -->
                    <!-- The same room for every kind of media, so the play button does not move when a stream
                         turns out to be live: a recorded video has its bar here, a live one says so. -->
                    <div
                        class="max-h-10 min-h-0 flex-shrink flex-grow basis-5"
                        aria-hidden="true"
                    />
                    <div ref="seekArea" class="relative flex-none">
                        <div
                            class="flex flex-col px-10"
                            :class="{ invisible: !timeKnown || live }"
                            data-test="mediaPlayerSeekBar"
                        >
                            <!-- The drawn bar shows what has played and what is loaded; the range on top of it
                             is what takes the touch, with only its thumb showing. -->
                            <!-- 44 px tall to take a thumb, laid out as the 20 px bar it was (the negative margin). -->
                            <div class="relative -my-3 flex h-11 items-center">
                                <!-- The time at the dot while it is dragged: the finger covers it, so it sits above. -->
                                <span
                                    v-if="scrubTime !== null"
                                    class="pointer-events-none absolute -top-5 z-10 -translate-x-1/2 rounded-md bg-slate-900 px-2 py-0.5 text-xs font-semibold tabular-nums text-white shadow-lg ring-1 ring-white/10"
                                    :style="{ left: `calc(8px + (100% - 16px) * ${progress})` }"
                                    data-test="mediaPlayerScrubTime"
                                    >{{ formatTime(scrubTime) }}</span
                                >
                                <div
                                    class="absolute inset-x-0 overflow-hidden rounded-full bg-black/10 transition-[height] duration-150 dark:bg-white/15"
                                    :class="scrubTime !== null ? 'h-3' : 'h-2'"
                                    aria-hidden="true"
                                >
                                    <div
                                        v-if="loadedShows"
                                        class="absolute inset-y-0 left-0 rounded-full bg-black/40 transition-[width] duration-300 dark:bg-white/50"
                                        :style="{ width: `${loaded * 100}%` }"
                                        data-test="mediaPlayerLoaded"
                                    />
                                    <div
                                        class="absolute inset-y-0 left-0 rounded-l-full bg-yellow-500"
                                        :class="{ 'rounded-r-full': !loadedShows }"
                                        :style="{ width: `${progress * 100}%` }"
                                    />
                                </div>
                                <input
                                    type="range"
                                    min="0"
                                    :max="duration || 0"
                                    step="1"
                                    :value="shownTime"
                                    :aria-label="t('media_player.seek')"
                                    class="relative h-11 w-full cursor-pointer appearance-none bg-transparent [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-yellow-500 [&::-moz-range-track]:bg-transparent [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-zinc-800 [&::-webkit-slider-thumb]:shadow-md dark:[&::-webkit-slider-thumb]:bg-white"
                                    :class="
                                        scrubTime !== null
                                            ? '[&::-moz-range-thumb]:opacity-100 [&::-webkit-slider-thumb]:opacity-100'
                                            : '[&::-moz-range-thumb]:opacity-0 [&::-webkit-slider-thumb]:opacity-0'
                                    "
                                    data-test="mediaPlayerSeek"
                                    @pointerdown="onSeekDown"
                                    @pointermove="onSeekMove"
                                    @input="scrub"
                                    @change="seekTo"
                                    @pointercancel="cancelScrub"
                                />
                            </div>
                            <div
                                class="mt-1 flex justify-between text-xs text-zinc-500 dark:text-zinc-300"
                            >
                                <span>{{ timeRow.elapsed }}</span>
                                <span>{{ timeRow.remaining }}</span>
                            </div>
                        </div>
                        <div
                            v-if="live"
                            class="absolute inset-0 flex items-center justify-center"
                            data-test="mediaPlayerLive"
                        >
                            <span
                                class="inline-flex items-center gap-2 rounded-full bg-red-600 px-3 py-1 text-xs font-bold uppercase tracking-wider text-white"
                            >
                                <span class="h-2 w-2 rounded-full bg-white" aria-hidden="true" />
                                {{ t("media_player.live") }}
                            </span>
                        </div>
                    </div>

                    <div
                        class="flex flex-none items-center justify-center"
                        :class="chapterSkipShown ? 'gap-4' : 'gap-8'"
                    >
                        <PlayerButton
                            v-if="chapterSkipShown"
                            class="h-10 w-10 !rounded-full disabled:opacity-40"
                            :disabled="!previousStepUseful"
                            :label="t('media_player.previous_chapter')"
                            data-test="mediaPlayerPreviousChapter"
                            @click="skipChapter(-1)"
                        >
                            <PlayerIcon name="previousChapter" class="h-6 w-6" />
                        </PlayerButton>
                        <PlayerButton
                            round
                            class="h-14 w-14 [@media(max-height:840px)]:h-12 [@media(max-height:840px)]:w-12"
                            :class="{ invisible: !timeKnown || live }"
                            :label="t('media_player.skip_back', { seconds: SKIP_SECONDS })"
                            data-test="mediaPlayerSkipBack"
                            @click="skip(-SKIP_SECONDS)"
                        >
                            <PlayerIcon
                                :skip="{ seconds: SKIP_SECONDS, direction: 'back' }"
                                class="h-8 w-8"
                            />
                        </PlayerButton>
                        <PlayerButton
                            round
                            class="h-20 w-20 disabled:opacity-100 [@media(max-height:840px)]:h-16 [@media(max-height:840px)]:w-16"
                            :label="
                                playerBusy
                                    ? t('video_player.loading')
                                    : playing
                                      ? t('media_player.pause')
                                      : t('media_player.play')
                            "
                            :data-test="
                                playerBusy
                                    ? starting
                                        ? 'mediaPlayerStarting'
                                        : 'mediaPlayerStalled'
                                    : 'mediaPlayerPlayPause'
                            "
                            :disabled="starting"
                            @click="togglePlay"
                        >
                            <!-- The player busy shows here, in play's place, as on the phone and the bar. -->
                            <svg
                                v-if="playerBusy"
                                class="h-[38px] w-[38px] animate-spin"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                stroke-width="2.4"
                                stroke-linecap="round"
                                aria-hidden="true"
                            >
                                <path d="M12 3a9 9 0 1 1-9 9" />
                            </svg>
                            <PlayerIcon
                                v-else-if="playing"
                                name="pause"
                                class="h-[38px] w-[38px]"
                            />
                            <PlayerIcon
                                v-else
                                name="play"
                                class="h-[38px] w-[38px] translate-x-[8%]"
                            />
                        </PlayerButton>
                        <PlayerButton
                            round
                            class="h-14 w-14 [@media(max-height:840px)]:h-12 [@media(max-height:840px)]:w-12"
                            :class="{ invisible: !timeKnown || live }"
                            :label="t('media_player.skip_forward', { seconds: SKIP_SECONDS })"
                            data-test="mediaPlayerSkipForward"
                            @click="skip(SKIP_SECONDS)"
                        >
                            <PlayerIcon
                                :skip="{ seconds: SKIP_SECONDS, direction: 'forward' }"
                                class="h-8 w-8"
                            />
                        </PlayerButton>
                        <PlayerButton
                            v-if="chapterSkipShown"
                            class="h-10 w-10 !rounded-full disabled:opacity-40"
                            :disabled="!nextStepUseful"
                            :label="t('media_player.next_chapter')"
                            data-test="mediaPlayerNextChapter"
                            @click="skipChapter(1)"
                        >
                            <PlayerIcon name="nextChapter" class="h-6 w-6" />
                        </PlayerButton>
                    </div>
                </template>
                <div class="max-h-10 min-h-0 flex-shrink flex-grow basis-6" aria-hidden="true" />
                <div
                    v-if="tabs.length"
                    role="tablist"
                    class="sticky bottom-0 mt-auto box-content flex h-12 w-full flex-none border-t border-zinc-300/60 bg-amber-50 dark:border-slate-600/60 dark:bg-slate-800 max-lg:pb-[max(env(safe-area-inset-bottom),var(--native-inset-bottom,0px))] [@media(max-height:840px)]:h-10"
                    :class="{ '!bg-transparent': wash, invisible: sheetTab }"
                    :aria-hidden="sheetTab ? 'true' : undefined"
                >
                    <button
                        v-for="tab in tabs"
                        :key="tab.id"
                        type="button"
                        role="tab"
                        class="flex flex-1 items-center justify-center gap-1.5 text-sm font-semibold"
                        :class="
                            sheetTab === tab.id
                                ? 'text-yellow-700 dark:text-yellow-400'
                                : 'text-zinc-600 dark:text-slate-300'
                        "
                        :aria-selected="sheetTab === tab.id"
                        :data-test="`mediaPlayerTab-${tab.id}`"
                        @click="toggleTab(tab.id)"
                    >
                        <ChevronUpIcon
                            class="h-4 w-4 transition-transform"
                            :class="{ 'rotate-180': sheetTab === tab.id }"
                        />
                        {{ tab.label }}
                    </button>
                </div>
            </div>

            <div
                v-if="!screen && sheetTab"
                class="absolute inset-x-0 bottom-0 z-20 flex flex-col rounded-t-2xl bg-white shadow-[0_-4px_16px_rgba(0,0,0,0.12)] dark:bg-slate-900 max-lg:pb-[max(env(safe-area-inset-bottom),var(--native-inset-bottom,0px))]"
                :style="{
                    top: `${sheetTop}px`,
                    transform: sheetDragY ? `translateY(${sheetDragY}px)` : undefined,
                    transition: sheetDragging
                        ? 'none'
                        : `transform ${SHEET_SLIDE_MS}ms ${SETTLE_EASING}`,
                }"
                ref="sheetEl"
                role="region"
                :aria-label="sheetLabel"
                data-test="mediaPlayerSheet"
                @pointerdown.stop="sheetGesture.pointer.onPointerdown"
                @pointermove="sheetGesture.pointer.onPointermove"
                @pointerup="sheetGesture.pointer.onPointerup"
                @pointercancel="sheetGesture.pointer.onPointercancel"
                @lostpointercapture="sheetGesture.pointer.onLostpointercapture"
                @touchstart.passive="sheetGesture.touch.onTouchstart"
                @touchmove="sheetGesture.touch.onTouchmove"
                @touchend="sheetGesture.touch.onTouchend"
                @touchcancel="sheetGesture.touch.onTouchcancel"
            >
                <!-- The grabber closes the sheet; the tabs under it say where the viewer is and switch. -->
                <button
                    type="button"
                    class="flex h-4 w-full flex-none items-center justify-center"
                    :aria-label="t('media_player.minimise')"
                    data-test="mediaPlayerSheetClose"
                    @click="closeSheet"
                >
                    <span class="h-1 w-10 rounded-full bg-zinc-300 dark:bg-slate-600" />
                </button>
                <div
                    role="tablist"
                    class="flex flex-none border-b border-zinc-200 dark:border-slate-700"
                >
                    <button
                        v-for="tab in tabs"
                        :key="tab.id"
                        type="button"
                        role="tab"
                        class="min-h-[44px] flex-1 border-b-2 text-sm font-semibold"
                        :class="
                            sheetTab === tab.id
                                ? 'border-yellow-500 text-zinc-900 dark:text-white'
                                : 'border-transparent text-zinc-500 dark:text-slate-400'
                        "
                        :aria-selected="sheetTab === tab.id"
                        :data-test="`mediaPlayerSheetTab-${tab.id}`"
                        @click="selectTab(tab.id)"
                    >
                        {{ tab.label }}
                    </button>
                    <button
                        type="button"
                        class="flex h-[44px] w-11 flex-none items-center justify-center text-zinc-500 hover:text-zinc-900 dark:text-slate-400 dark:hover:text-white"
                        :aria-label="t('media_player.minimise')"
                        data-test="mediaPlayerSheetCloseButton"
                        @click="closeSheet"
                    >
                        <XMarkIcon class="h-5 w-5" />
                    </button>
                </div>

                <MediaPlayerUpNext
                    v-if="sheetTab === 'upnext'"
                    :series="upNext.series"
                    :series-title="upNext.seriesTitle"
                    :related="upNext.related"
                    :current-id="content?.parentId"
                    :tags="upNext.tags"
                    :selected-tag="upNextTag"
                    @select="playNext"
                    @select-tag="upNextTag = $event"
                />
                <MediaPlayerChapters
                    v-else-if="sheetTab === 'chapters'"
                    :chapters="chapters"
                    :current-time="currentTime"
                    :cue-at="chapterCueAt"
                    :duration="duration"
                    @select="playChapter"
                />
            </div>
            <!-- One engine, moved between the screen and the card: a copy in each was a second player
                 that started from the last saved position whenever the card was minimised or expanded. -->
            <Teleport defer :to="screen ? '#lmp-engine-screen' : '#lmp-engine-card'">
                <MediaPlayerWrapper
                    ref="engine"
                    :content="content"
                    :language="item.language"
                    :start-audio="startAudio"
                    :sound-in-place="soundInPlace"
                    :minimised="!expanded"
                    :next-up="playerNextUp"
                    :up-next="playerUpNext"
                    :autoplay-next="autoplayNext"
                    autoplay
                    @nextupselect="swapToNext"
                    @upnextselect="swapToNext"
                    @nowplayingaction="onNowPlayingAction"
                    @miniplayeraction="onMiniPlayerAction"
                    @downloadaction="onDownloadAction"
                    inline
                    :caption-band="screen && captionBand ? 64 : 0"
                    :fullscreen-on-play="isNativeApp()"
                    :windowed-controls="screen && webFill"
                    :captions-hidden="
                        screen &&
                        ((webCaptionsBelow && !webFill) || (isNativeApp() && screenCovered))
                    "
                />
            </Teleport>
        </section>

        <div
            v-if="audioFullscreen && !nowPlaying && content && state"
            ref="screenEl"
            data-lmpl-host-screen
            class="lmpl-root z-[70]"
            style="position: fixed; inset: 0; width: 100%; height: 100%; aspect-ratio: auto"
            data-test="mediaPlayerAudioFullscreen"
            @keydown.esc="audioFullscreen = false"
        >
            <AudioFullscreen
                @lyrics="lyricsShown = $event"
                :title="content.title"
                :subtitle="nowPlayingSubtitle"
                :artwork="screenArtwork"
                :thumb-hash="nowPlayingHash"
                appearance="dark"
                :chapters="chapters"
                :current-time="currentTime"
                :duration="duration"
                :buffered-end="state.bufferedEnd"
                :playing="playing"
                :busy="playerBusy"
                :live="live"
                :chapter-index="screenChapterIndex"
                :playback-rate="state.playbackRate"
                :audio-tracks="screenTracks"
                :active-audio-track-id="state.activeAudioTrackId"
                :sleep-timer="sleepTimer"
                :sleep-minutes="sleepPickedMinutes"
                :has-browse="tabs.length > 0"
                :up-next="browseUpNext"
                chapters-sheet
                :skip-back-seconds="SKIP_SECONDS"
                :skip-forward-seconds="SKIP_SECONDS"
                :chapter-mask="screenChapterMask"
                :thumbnail-at="chapterThumbnailAt"
                :messages="screenMessages"
                :subtitle-tracks="state.subtitleTracks"
                :active-subtitle-track-id="state.activeSubtitleTrackId"
                :lyrics="lyrics"
                :qualities="screenQualities"
                :active-quality-id="state?.activeQualityId ?? 'auto'"
                :playing-height="handle?.playingHeight"
                :playing-bandwidth="handle?.playingBandwidth"
                :data-saver="playbackDataSaverLevel"
                :host-strip="soundStrip"
                fullscreen-active
                @play="handle?.play()"
                @pause="handle?.pause()"
                @scrub="onNowPlayingScrub"
                @fullscreen="audioFullscreen = false"
                @exit="audioFullscreen = false"
                @toggle-play="togglePlay"
                @seek="(time) => controller?.seek(time)"
                @seek-chapter="(chapter: Chapter) => controller?.seek(chapter.startTime)"
                @upnextselect="
                    (id) => {
                        const next = browseContents.find((doc) => doc._id === id);
                        if (next) playNext(next);
                    }
                "
                @rate="(rate) => controller?.setPlaybackRate(rate)"
                @audio-track="(id: string) => controller?.setAudioTrack(id)"
                @sleep="setSleep"
                @subtitle-track="(id: string | null) => controller?.setSubtitleTrack(id)"
                @quality="(id) => controller?.setQuality(id)"
                @data-saver="pickDataSaver"
            >
                <template v-if="nowPlayingStrip && overlayHoldsStrip" #roster>
                    <ScrubRoster
                        v-if="nowPlayingRoster"
                        :tiles="nowPlayingRoster.tiles"
                        :wave-bars="nowPlayingRoster.waveBars"
                        :wash="nowPlayingRoster.wash"
                        :tile-width="nowPlayingRoster.tileWidth"
                        :height="nowPlayingRoster.height"
                        :marker-x="nowPlayingRoster.markerX"
                        :bottom="nowPlayingRoster.bottom"
                        :left="nowPlayingRoster.left"
                        :strip-width="nowPlayingRoster.width"
                        interactive
                        :ref="(el) => (rosterEl = ((el as any)?.$el as HTMLElement) ?? null)"
                        data-test="mediaPlayerNowPlayingRoster"
                        @pointerdown.stop="onRosterDown"
                        @pointermove.stop="onRosterMove"
                        @pointerup.stop="onRosterUp"
                        @pointercancel.stop="onRosterUp"
                    />
                    <button
                        type="button"
                        class="lmpl-afs-stripclose"
                        :style="{
                            '--lmpl-strip-top-from-bottom': `${nowPlayingStrip.bottom + nowPlayingStrip.height}px`,
                            ...(nowPlayingRoster?.left
                                ? {
                                      right: 'auto',
                                      left: `${nowPlayingRoster.left + nowPlayingRoster.width - 40}px`,
                                  }
                                : {}),
                        }"
                        :aria-label="known('media_player.close_frames') ?? 'Close the frames'"
                        data-test="mediaPlayerStripClose"
                    >
                        <svg
                            viewBox="0 0 24 24"
                            width="18"
                            height="18"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="2.2"
                            stroke-linecap="round"
                            aria-hidden="true"
                        >
                            <path d="M6 6l12 12M18 6L6 18" />
                        </svg>
                    </button>
                </template>
                <template #audio-tool>
                    <MediaPlayerVolume
                        v-if="volumeCardWanted"
                        :muted="muted"
                        :volume="volume"
                        @mute="setMuted"
                        @volume="setVolume"
                        @step="stepVolume"
                    />
                </template>
                <template #cast>
                    <button
                        v-if="handle?.airPlayAvailable || handle?.castAvailable"
                        type="button"
                        class="lmpl-afs-toolcell"
                        :aria-label="t(isMac ? 'media_player.airplay' : 'media_player.cast')"
                        data-test="mediaPlayerAudioFullscreenCast"
                        @click="
                            handle?.airPlayAvailable
                                ? handle.showAirPlayPicker?.()
                                : handle?.showCastPicker?.()
                        "
                    >
                        <span class="lmpl-afs-toolbadge"></span>
                        <PlayerIcon :name="isMac ? 'airplay' : 'cast'" class="lmpl-afs-toolglyph" />
                        <span class="lmpl-afs-toollabel">{{
                            t(isMac ? "media_player.airplay" : "media_player.cast")
                        }}</span>
                    </button>
                </template>
            </AudioFullscreen>
        </div>

        <!-- Rides on the menu: it moves down with it when the menu steps aside on scroll,
             stopping above the home indicator. -->
        <!-- Under the bar hangs a strip of its colour as tall as the home indicator's space: covered by the
             menu while that shows, it reaches the screen's edge once the menu slides away. -->
        <!-- One flat colour, the post image's own, so nothing behind the bar has to be blurred. -->
        <div
            v-if="!expanded"
            v-show="!keyboardOpen"
            ref="bar"
            class="group fixed z-40 flex h-16 cursor-pointer touch-none select-none items-center gap-0.5 pr-1 text-white transition-[transform,left,right,bottom,border-radius,box-shadow] duration-700 ease-[cubic-bezier(0.32,0.72,0,1)] will-change-transform after:content-[''] lg:bottom-5 lg:left-auto lg:right-5 lg:w-96 lg:translate-y-0 lg:overflow-hidden lg:rounded-xl lg:shadow-2xl lg:shadow-black/30 lg:after:hidden"
            :class="[
                floatingCard
                    ? 'inset-x-2 bottom-[calc(var(--mobile-menu-h,0px)+var(--card-gap)-max(env(safe-area-inset-bottom),var(--native-inset-bottom,0px)))] overflow-hidden rounded-[14px] shadow-xl shadow-black/30 [--card-gap:max(6px,env(safe-area-inset-bottom)_-_16px,var(--native-inset-bottom,0px)_+_6px)]'
                    : 'inset-x-0 bottom-[var(--mobile-menu-h,0px)] after:absolute after:inset-x-0 after:top-full after:h-[max(env(safe-area-inset-bottom),var(--native-inset-bottom,0px))] after:[background:inherit]',
                barTint ? '' : 'bg-zinc-900',
                nativeOwnsBar ? 'pointer-events-none opacity-0' : '',
                mobileChrome.hidden.value
                    ? 'translate-y-[calc(var(--mobile-menu-h,0px)-max(env(safe-area-inset-bottom),var(--native-inset-bottom,0px)))]'
                    : 'translate-y-0',
            ]"
            :style="[barFill, barDragStyle]"
            :aria-hidden="nativeOwnsBar || undefined"
            data-test="mediaPlayerBar"
            @pointerdown="barGesture.pointer.onPointerdown"
            @pointermove="barGesture.pointer.onPointermove"
            @pointerup="barGesture.pointer.onPointerup"
            @pointercancel="barGesture.pointer.onPointercancel"
            @lostpointercapture="barGesture.pointer.onLostpointercapture"
            @click="onBarClick"
            @transitionrun="nativeOwnsBar && followBarFrames()"
            @transitionend="nativeOwnsBar && stopFollowingBar()"
            @transitioncancel="nativeOwnsBar && stopFollowingBar()"
        >
            <!-- Behind everything in the bar, edge to edge. -->
            <ThumbHashWash :hash="barHash" class="-z-10" />
            <!-- Along the bar's top on a phone; along the whole foot of a card (a computer's, or a phone's while
                 reading), under the picture too. -->
            <div
                v-if="!live"
                class="pointer-events-none absolute inset-x-0 z-10 h-[3px] bg-white/25 lg:bottom-0 lg:left-7 lg:top-auto"
                :class="floatingCard ? 'bottom-0' : 'top-0'"
                aria-hidden="true"
            >
                <div
                    class="h-full bg-yellow-500"
                    :style="{ width: `${progress * 100}%` }"
                    data-test="mediaPlayerBarProgress"
                />
            </div>
            <!-- The way up has a box of its own at the bar's left end, so nothing sits over the picture. -->
            <button
                type="button"
                class="-mr-0.5 flex h-[calc(100%-3px)] w-7 flex-none items-center justify-center self-start [transition:transform_700ms_cubic-bezier(0.32,0.72,0,1)] active:bg-white/10 lg:mr-0 [@media(hover:hover)]:hover:bg-white/10"
                :aria-label="t('media_player.expand')"
                data-test="mediaPlayerBarExpandBadge"
                :class="lineAtFoot ? '' : 'translate-y-[3px]'"
                @click="expandMediaPlayer"
            >
                <ChevronUpIcon class="h-5 w-5" />
            </button>
            <!-- The cover is the sound screen's in small, a rounded tile, for sound and video alike; centred in the
                 bar less its progress line. -->
            <button
                type="button"
                class="relative flex h-full flex-none items-center pl-2 text-left"
                :aria-label="t('media_player.expand')"
                data-test="mediaPlayerBarPicture"
                @click="expandMediaPlayer"
            >
                <img
                    v-if="barCover"
                    :src="barCover"
                    :srcset="barCoverSrcset"
                    :sizes="barCoverSrcset ? '48px' : undefined"
                    alt=""
                    class="h-12 w-12 flex-none rounded-lg object-cover shadow-md shadow-black/40 ring-1 ring-white/10 transition-transform duration-700 ease-[cubic-bezier(0.32,0.72,0,1)]"
                    :class="lineAtFoot ? '-translate-y-[1.5px]' : 'translate-y-[1.5px]'"
                    draggable="false"
                    data-test="mediaPlayerBarCover"
                    @error="barCoverFailed = true"
                />
                <span
                    v-else
                    class="flex h-12 w-12 flex-none items-center justify-center rounded-lg bg-white/10 text-white/70 shadow-md shadow-black/40 ring-1 ring-white/10 transition-transform duration-700 ease-[cubic-bezier(0.32,0.72,0,1)]"
                    :class="lineAtFoot ? '-translate-y-[1.5px]' : 'translate-y-[1.5px]'"
                    aria-hidden="true"
                    data-test="mediaPlayerBarCover"
                >
                    <MusicalNoteIcon class="h-6 w-6" />
                </span>
            </button>
            <button
                type="button"
                class="flex h-full min-w-0 flex-1 flex-col justify-center pl-3 text-left"
                data-test="mediaPlayerBarTitle"
                @click="expandMediaPlayer"
            >
                <span class="block w-full truncate text-sm font-semibold">{{ content.title }}</span>
                <span v-if="content.author" class="block w-full truncate text-xs text-white/75">{{
                    content.author
                }}</span>
            </button>
            <span
                v-if="playerBusy || !state"
                class="flex h-11 w-11 flex-shrink-0 items-center justify-center"
                role="status"
                :aria-label="t('video_player.loading')"
                data-test="mediaPlayerBarBusy"
            >
                <svg
                    class="h-6 w-6 animate-spin"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2.4"
                    stroke-linecap="round"
                    aria-hidden="true"
                >
                    <path d="M12 3a9 9 0 1 1-9 9" />
                </svg>
            </span>
            <button
                v-else
                type="button"
                class="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full active:bg-white/10 [@media(hover:hover)]:hover:bg-white/10"
                :aria-label="playing ? t('media_player.pause') : t('media_player.play')"
                data-test="mediaPlayerBarPlayPause"
                @click="togglePlay"
            >
                <PlayerIcon v-if="playing" name="pause" class="h-7 w-7" />
                <PlayerIcon v-else name="play" class="h-7 w-7 translate-x-[8%]" />
            </button>
            <button
                type="button"
                class="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full active:bg-white/10 [@media(hover:hover)]:hover:bg-white/10"
                :aria-label="t('media_player.close')"
                data-test="mediaPlayerBarClose"
                @click="closeMediaPlayer"
            >
                <XMarkIcon class="h-7 w-7 text-white/85" />
            </button>
        </div>
    </template>
    <LDialog
        v-model:open="strictVideoAsk"
        :title="textOr('media_player.strict_video_title', 'Watch the video?')"
        :description="
            textOr(
                'media_player.strict_video_description',
                'Data saver is on Strict, which plays the sound only. Watching the video sets data saver to Light: the video plays at a low quality.',
            )
        "
        :primaryAction="confirmStrictVideo"
        :primaryButtonText="textOr('media_player.strict_video_confirm', 'Watch video')"
        :secondaryAction="() => (strictVideoAsk = false)"
        :secondaryButtonText="textOr('media_player.cancel', 'Cancel')"
    />
</template>
