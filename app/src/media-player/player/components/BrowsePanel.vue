<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from "vue";
import type { Chapter, ThumbnailSpriteCue } from "@luminary-media-converter/player-web";
import type { PlayerMessages } from "../messages";
import { numberedChapter } from "../ui/chapterBar";
import { chapterFrameTime } from "../ui/chapterFrameTime";
import { formatClock } from "../ui/scrubPreview";
import { withSectionHeadings, type PlayerUpNextItem } from "../upNext";
import NextUpThumb from "./NextUpThumb.vue";

/**
 * Chapters and More, in a drawer that rises from the foot over a scrim: tabs for what there is, the open list's count,
 * a close button, the list under them. The web player's full screen and the now-playing screen both show it, so it
 * looks and behaves the same in both: Escape, a tap on the scrim or a drag down on its grip closes it, and the arrow
 * keys move between tabs.
 *
 * It holds nothing of its own beyond which tab is showing: what is picked goes out as an event, and the host
 * decides what follows (and closes the panel).
 */
const props = defineProps<{
    chapters: readonly Chapter[];
    /** The chapter the playhead is in; -1 for none. */
    currentChapter: number;
    upNext?: readonly PlayerUpNextItem[];
    messages: PlayerMessages;
    /** An id prefix, so two players on a page do not share element ids. */
    idPrefix: string;
    /** The tab to open on, when it has anything to show. */
    initialTab?: "chapters" | "upnext";
    /** The scrub preview's frame at a time, once its thumbnails are in: each chapter shows the one at its middle. */
    thumbnailAt?: (seconds: number) => ThumbnailSpriteCue | null;
    /** Where the last chapter ends, for its picture. */
    duration?: number;
}>();

const emit = defineEmits<{
    close: [];
    "pick-chapter": [chapter: Chapter];
    "pick-upnext": [id: string];
}>();

type Tab = "chapters" | "upnext";

const upNextRows = computed(() => withSectionHeadings(props.upNext ?? []));

/** A tab with nothing in it is not offered; More alone is named for what it holds. */
const tabs = computed<{ id: Tab; label: string }[]>(() => [
    ...(props.chapters.length ? [{ id: "chapters" as const, label: props.messages.chapters }] : []),
    ...(upNextRows.value.length
        ? [
              {
                  id: "upnext" as const,
                  label: props.chapters.length ? props.messages.more : props.messages.moreHeading,
              },
          ]
        : []),
]);

const requested = ref<Tab>(props.initialTab ?? "chapters");
const active = computed<Tab | null>(
    () => tabs.value.find((tab) => tab.id === requested.value)?.id ?? tabs.value[0]?.id ?? null,
);

/** The open list's size: the chapters, or the items besides the one playing. */
const count = computed(() =>
    active.value === "chapters"
        ? String(props.chapters.length)
        : props.messages.moreCount.replace(
              "{count}",
              String((props.upNext ?? []).filter((item) => !item.current).length),
          ),
);

const el = ref<HTMLElement | null>(null);
const baseId = `${props.idPrefix}-browse`;
const tabId = (tab: Tab): string => `${baseId}-tab-${tab}`;

/** Start times share one format, so a long video's list lines up. */
const haveHours = computed(() => props.chapters.some((chapter) => chapter.startTime >= 3600));

/**
 * A chapter's picture: the preview frame at its middle, which says more of what it is about than its first frame, cut
 * out of its sprite sheet and scaled to the tile. A sheet's whole size is not in a cue, so the crop is drawn at its
 * own size and the whole scaled, as the scrub preview does.
 */
const chapterFrames = computed(() =>
    props.chapters.map((_, index) => {
        const cue =
            props.thumbnailAt?.(chapterFrameTime(props.chapters, index, props.duration)) ?? null;
        if (!cue) return null;
        if (!cue.w || !cue.h) {
            return {
                backgroundImage: `url("${cue.spriteUrl}")`,
                backgroundSize: "cover",
                backgroundPosition: "center",
                inset: "0",
            };
        }
        return {
            width: `${cue.w}px`,
            height: `${cue.h}px`,
            backgroundImage: `url("${cue.spriteUrl}")`,
            backgroundPosition: `-${cue.x}px -${cue.y}px`,
            "--lmpl-cue-w": String(cue.w),
        };
    }),
);

function selectTab(tab: Tab, focus = false): void {
    requested.value = tab;
    if (focus) void nextTick(() => document.getElementById(tabId(tab))?.focus());
}

function onKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        emit("close");
        return;
    }
    const all = tabs.value;
    const onTab = event.target instanceof Element && event.target.closest('[role="tab"]') !== null;
    if (!onTab || all.length < 2) return;
    const index = all.findIndex((tab) => tab.id === active.value);
    const last = all.length - 1;
    const next =
        event.key === "ArrowRight"
            ? (index + 1) % all.length
            : event.key === "ArrowLeft"
              ? (index + last) % all.length
              : event.key === "Home"
                ? 0
                : event.key === "End"
                  ? last
                  : -1;
    if (next < 0) return;
    event.preventDefault();
    event.stopPropagation();
    selectTab(all[next]!.id, true);
}

// Opened: the chapter playing is in view, and the tab that is showing has the focus.
// Only the list scrolls: scrollIntoView and a plain focus() would also scroll the screen under the drawer.
onMounted(async () => {
    requested.value = active.value ?? "chapters";
    await nextTick();
    const body = el.value?.querySelector<HTMLElement>(".lmpl-browse-body");
    const row = body?.querySelector<HTMLElement>('[aria-current="true"]');
    if (body && row) {
        const rowTop = row.getBoundingClientRect().top - body.getBoundingClientRect().top;
        body.scrollTop = Math.max(0, rowTop + row.offsetHeight / 2 - body.clientHeight / 2);
    }
    el.value
        ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
        ?.focus({ preventScroll: true });
});

/** How far a drag down on the grip goes before it lets the drawer go. */
const DRAG_CLOSE_PX = 64;
const dragFrom = ref<{ id: number; y: number } | null>(null);
const dragBy = ref(0);
function onGripDown(event: PointerEvent): void {
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    dragFrom.value = { id: event.pointerId, y: event.clientY };
    dragBy.value = 0;
}
function onGripMove(event: PointerEvent): void {
    if (dragFrom.value?.id !== event.pointerId) return;
    dragBy.value = Math.max(0, event.clientY - dragFrom.value.y);
}
function onGripUp(event: PointerEvent): void {
    if (dragFrom.value?.id !== event.pointerId) return;
    const far = dragBy.value >= DRAG_CLOSE_PX;
    dragFrom.value = null;
    dragBy.value = 0;
    if (far && event.type === "pointerup") emit("close");
}

/** Whether the focus is in the panel, so the host knows to give it back to its button. */
function hasFocus(): boolean {
    return el.value?.contains(document.activeElement) ?? false;
}
defineExpose({ hasFocus });
</script>

<template>
    <!-- Taps outside close it; stopped here so they do not also pause the video. -->
    <div
        class="lmpl-browse-scrim"
        aria-hidden="true"
        @pointerdown.stop
        @pointerup.stop
        @dblclick.stop
        @click.stop="emit('close')"
    ></div>
    <div
        :id="baseId"
        ref="el"
        class="lmpl-browse"
        :class="{ 'lmpl-browse-dragging': dragFrom !== null }"
        :style="dragBy ? { transform: `translateY(${dragBy}px)` } : undefined"
        role="dialog"
        :aria-label="messages.browse"
        data-test="browsePanel"
        @keydown="onKeydown"
        @pointerdown.stop
        @pointerup.stop
        @dblclick.stop
        @click.stop
    >
        <div
            class="lmpl-browse-grip"
            aria-hidden="true"
            data-test="browseGrip"
            @pointerdown="onGripDown"
            @pointermove="onGripMove"
            @pointerup="onGripUp"
            @pointercancel="onGripUp"
        >
            <span></span>
        </div>
        <div class="lmpl-browse-head">
            <div class="lmpl-browse-tabs" role="tablist" :aria-label="messages.browse">
                <button
                    v-for="tab in tabs"
                    :id="tabId(tab.id)"
                    :key="tab.id"
                    type="button"
                    role="tab"
                    class="lmpl-browse-tab"
                    :aria-selected="active === tab.id"
                    :aria-controls="`${tabId(tab.id)}-panel`"
                    :tabindex="active === tab.id ? 0 : -1"
                    @click="selectTab(tab.id)"
                >
                    {{ tab.label }}
                </button>
            </div>
            <span v-if="active" class="lmpl-browse-count" data-test="browseCount">{{ count }}</span>
            <button
                type="button"
                class="lmpl-browse-close"
                :aria-label="messages.closeBrowse"
                @click="emit('close')"
            >
                <svg
                    viewBox="0 0 24 24"
                    width="20"
                    height="20"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2.2"
                    stroke-linecap="round"
                    aria-hidden="true"
                >
                    <path d="M6 6l12 12M18 6L6 18" />
                </svg>
            </button>
        </div>

        <div
            v-if="active"
            :id="`${tabId(active)}-panel`"
            class="lmpl-browse-body"
            role="tabpanel"
            :aria-labelledby="tabId(active)"
        >
            <ol v-if="active === 'chapters'" class="lmpl-browse-list">
                <li v-for="(chapter, index) in chapters" :key="`${chapter.startTime}-${index}`">
                    <button
                        type="button"
                        class="lmpl-browse-row lmpl-chapter"
                        :aria-current="index === currentChapter ? 'true' : undefined"
                        @click="emit('pick-chapter', chapter)"
                    >
                        <span class="lmpl-upnext-thumb lmpl-chapter-tile" aria-hidden="true">
                            <span
                                v-if="chapterFrames[index]"
                                class="lmpl-chapter-frame"
                                :style="chapterFrames[index]!"
                                data-test="chapterFrame"
                            ></span>
                            <svg
                                v-else
                                viewBox="0 0 24 24"
                                width="22"
                                height="22"
                                fill="none"
                                stroke="currentColor"
                                stroke-width="1.8"
                                stroke-linecap="round"
                                stroke-linejoin="round"
                            >
                                <path d="M10 6h10M10 12h10M10 18h10" />
                                <rect x="3.5" y="4.5" width="3" height="3" rx="0.8" />
                                <rect
                                    x="3.5"
                                    y="10.5"
                                    width="3"
                                    height="3"
                                    rx="0.8"
                                    fill="currentColor"
                                />
                                <rect x="3.5" y="16.5" width="3" height="3" rx="0.8" />
                            </svg>
                        </span>
                        <span class="lmpl-upnext-text">
                            <span class="lmpl-upnext-title">{{
                                numberedChapter(index, chapter.title)
                            }}</span>
                            <span class="lmpl-upnext-subtitle lmpl-chapter-time">{{
                                formatClock(chapter.startTime, haveHours)
                            }}</span>
                        </span>
                    </button>
                </li>
            </ol>
            <ul v-else class="lmpl-browse-list">
                <template v-for="row in upNextRows" :key="row.item.id">
                    <li v-if="row.heading" class="lmpl-browse-heading" role="presentation">
                        {{ row.heading }}
                    </li>
                    <li>
                        <button
                            type="button"
                            class="lmpl-browse-row lmpl-upnext"
                            :aria-current="row.item.current ? 'true' : undefined"
                            @click="row.item.current || emit('pick-upnext', row.item.id)"
                        >
                            <span class="lmpl-upnext-thumb">
                                <!-- As the up next strip's cards: the picture, else its fallback, else the plain tile. -->
                                <NextUpThumb :item="row.item" />
                            </span>
                            <span class="lmpl-upnext-text">
                                <span class="lmpl-upnext-title">{{ row.item.title }}</span>
                                <span v-if="row.item.subtitle" class="lmpl-upnext-subtitle">{{
                                    row.item.subtitle
                                }}</span>
                            </span>
                        </button>
                    </li>
                </template>
            </ul>
        </div>
    </div>
</template>
