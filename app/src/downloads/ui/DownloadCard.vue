<script setup lang="ts">
import { computed, inject, ref, watch, type Component } from "vue";
import { useI18n } from "vue-i18n";
import { db, useDexieLiveQuery, type ContentDto } from "luminary-shared";
import {
    ArrowPathIcon,
    CheckIcon,
    Cog6ToothIcon,
    ChevronDownIcon,
    ExclamationTriangleIcon,
    InformationCircleIcon,
    KeyIcon,
    PauseIcon,
    PlayIcon,
    SignalIcon,
    StopIcon,
} from "@heroicons/vue/20/solid";
import { PlayIcon as OverlayPlayIcon } from "@heroicons/vue/24/solid";
import { DownloadsKey } from "@/build-time/contracts/downloads/token";
import type { DownloadEntry } from "@/build-time/contracts/downloads/contract";
import { contentFromSnapshot } from "../content";
import {
    displayedStatus,
    isPlayable,
    plannedBytes,
    remainingBytes,
    statusKey,
    storedBytes,
} from "../entries";
import { cardView, chapterCount, type CardAction } from "../page";
import { formatBytes } from "../texts";
import DropdownMenu from "@/components/common/DropdownMenu.vue";
import DownloadBadge from "./DownloadBadge.vue";
import MeteredConfirmDialog from "./MeteredConfirmDialog.vue";
import DownloadVolumeTag from "./DownloadVolumeTag.vue";

type Props = {
    entry: DownloadEntry;
    /** The list is choosing downloads to delete: a tap selects instead of playing. */
    selecting?: boolean;
    selected?: boolean;
    /** The player is playing this download. */
    playing?: boolean;
};
const props = withDefaults(defineProps<Props>(), {
    selecting: false,
    selected: false,
    playing: false,
});
const emit = defineEmits<{ toggle: [] }>();

const service = inject(DownloadsKey, undefined);
const { t, locale } = useI18n();

const id = computed(() => props.entry.downloadId);
const title = computed(() => props.entry.content.title);

// Read as numbers, so a progress tick re-renders only the card whose figures changed.
const bytesDone = computed(() => service?.progress.value.get(id.value)?.bytesDone);
const bytesTotal = computed(() => service?.progress.value.get(id.value)?.bytesTotal);
const liveProgress = () =>
    bytesDone.value === undefined
        ? undefined
        : {
              downloadId: id.value,
              bytesDone: bytesDone.value,
              bytesTotal: bytesTotal.value ?? 0,
              bytesPerSecond: 0,
              units: {},
          };

const shown = computed(() => displayedStatus(props.entry, liveProgress()));
const percent = computed(() => Math.floor(shown.value.progress * 100));
const transferring = computed(
    () => shown.value.status !== "complete" && props.entry.status !== "revoked",
);
const statusText = computed(() => t(statusKey(props.entry, liveProgress())));
/** The mark already says "downloaded", and a running transfer is told by its percentage. */
const statusSpoken = computed(
    () => shown.value.status === "complete" || shown.value.status === "downloading",
);

const size = (bytes: number) => formatBytes(bytes, locale.value);
const sizeText = computed(() => {
    const planned = plannedBytes(props.entry);
    const stored = storedBytes(props.entry, liveProgress());
    return transferring.value && stored < planned
        ? t("downloads.page.size_of", { done: size(stored), total: size(planned) })
        : size(planned);
});

function languageName(code: string): string {
    try {
        return new Intl.DisplayNames([locale.value], { type: "language" }).of(code) ?? code;
    } catch {
        return code;
    }
}

const selectionText = computed(() => {
    const selection = props.entry.selection;
    const parts = [
        selection.kind === "audio"
            ? t("downloads.page.kind_audio")
            : t("downloads.page.kind_video"),
    ];
    if (selection.kind === "video" && selection.qualityId) parts.push(`${selection.qualityId}p`);
    if (selection.audioLanguage) parts.push(languageName(selection.audioLanguage));
    return parts.join(" · ");
});

const chapters = computed(() => chapterCount(props.entry));

// The content doc, live so the wizard opens with one that syncs in while the page is open.
const stored = useDexieLiveQuery(
    (contentId: string) => db.docs.get(contentId) as Promise<ContentDto | undefined>,
    { deps: () => props.entry.content.contentId, immediate: true },
);

const view = computed(() => cardView(props.entry, service?.storage.value?.volumes ?? []));

const volumeKind = computed(() => {
    const volumes = service?.storage.value?.volumes ?? [];
    //const hasSdCard = volumes.some((v) => v.kind === "removable");
    if (!volumes.some((v) => v.kind === "card")) return undefined;

    return volumes.find((v) => v.id === props.entry.volumeId)?.kind;
});

const artwork = ref<string | undefined>(undefined);
watch(
    () => [id.value, props.entry.content.artwork] as const,
    async ([downloadId, path]) => {
        if (!service || !path) {
            artwork.value = undefined;
            return;
        }
        const url = await service.artwork(downloadId);
        if (downloadId === id.value) artwork.value = url;
    },
    { immediate: true },
);

const contentDoc = () => stored.value ?? contentFromSnapshot(props.entry);

/** Opens the download wizard with what is already held as its selection. */
function openWizard() {
    if (props.selecting || !service) return;
    void service.openSheet(contentDoc(), {
        context: "downloads",
        selection: props.entry.selection,
    });
}

/** A tap on the card plays the copy on the device; with nothing to play, the wizard says why. */
function openCard() {
    if (props.selecting || !service) return;
    if (isPlayable(props.entry, service.storage.value)) void service.playDownload(contentDoc());
    else openWizard();
}

// ---- actions ----------------------------------------------------------------------------------------------

const busy = ref(false);
const askingMetered = ref(false);

async function run(task: () => Promise<unknown>) {
    if (busy.value) return;
    busy.value = true;
    try {
        await task();
    } finally {
        busy.value = false;
    }
}

function resume(meteredConsent: boolean) {
    void run(() => service!.resume(id.value, { meteredConsent }));
}

function act(action: CardAction) {
    if (!service) return;
    switch (action) {
        case "pause":
            void run(() => service.pause(id.value));
            return;
        case "resume":
        case "retry":
            // On mobile data the viewer chooses first; the answer travels with the resume.
            if (service.network.value.metered) askingMetered.value = true;
            else resume(false);
            return;
        case "useMobileData":
            askingMetered.value = true;
            return;
        case "cancel":
            void run(() => service.cancel(id.value));
            return;
        case "fetchKey":
            void run(() => service.lifecycle.recheck());
            return;
    }
}

const hasActions = computed(() => !props.selecting && view.value.actions.length > 0);
/** Whether anything sits in the row at the bottom of the card. */
const hasFooter = computed(
    () => Boolean(volumeKind.value) || hasActions.value || Boolean(view.value.attention),
);

/** The explanation floats over the list, so a long message does not stretch the card. */
const attentionOpen = ref(false);

/** The row is outside the card's tap target, so a tap beside its buttons is passed on. */
function tapFooter() {
    if (props.selecting) emit("toggle");
    else openCard();
}

const ACTIONS: Record<CardAction, { key: string; icon: Component }> = {
    fetchKey: { key: "downloads.page.fetch_key", icon: KeyIcon },
    useMobileData: { key: "downloads.page.use_mobile_data", icon: SignalIcon },
    resume: { key: "downloads.page.resume", icon: PlayIcon },
    retry: { key: "downloads.page.retry", icon: ArrowPathIcon },
    pause: { key: "downloads.page.pause", icon: PauseIcon },
    cancel: { key: "downloads.page.cancel", icon: StopIcon },
};

/** Their icons say it, so the pills stay narrow and the row does not wrap. */
const ICON_ONLY = new Set<CardAction>(["pause", "resume"]);

const NEUTRAL =
    "bg-zinc-500/10 text-zinc-700 [@media(hover:hover)]:hover:bg-zinc-500/20 dark:bg-slate-400/15 dark:text-slate-200 dark:[@media([@media(hover:hover)]:hover:hover)]:hover:bg-slate-400/25";
const PRIMARY =
    "bg-yellow-500 text-yellow-950 [@media(hover:hover)]:hover:bg-yellow-400 dark:bg-yellow-500 dark:[@media([@media(hover:hover)]:hover:hover)]:hover:bg-yellow-400";
const DESTRUCTIVE =
    "bg-red-500/10 text-red-700 [@media(hover:hover)]:hover:bg-red-500/20 dark:bg-red-400/15 dark:text-red-300 dark:[@media([@media(hover:hover)]:hover:hover)]:hover:bg-red-400/25";

/** Going on is the main choice and stopping is final; holding is neutral. */
const ACTION_STYLE: Record<CardAction, string> = {
    fetchKey: PRIMARY,
    useMobileData: PRIMARY,
    resume: PRIMARY,
    retry: PRIMARY,
    pause: NEUTRAL,
    cancel: DESTRUCTIVE,
};
</script>

<template>
    <article
        class="relative flex min-h-24 flex-col overflow-hidden rounded-lg bg-white shadow transition-shadow dark:bg-slate-800 [@media(hover:hover)]:hover:shadow-lg"
        :class="[
            selecting && selected
                ? 'ring-2 ring-yellow-500 dark:ring-yellow-400'
                : 'ring-1 ring-zinc-950/10 dark:ring-white/10',
            // On the card, not the tap target, so the tint also covers the footer row.
            { '[@media(hover:hover)]:hover:bg-zinc-500/5': !selecting },
        ]"
        :aria-label="title"
        :data-download-id="entry.downloadId"
        :data-status="entry.status"
        data-test="download-card"
    >
        <component
            :is="selecting ? 'label' : 'button'"
            v-bind="selecting ? {} : { type: 'button' }"
            class="flex w-full flex-1 text-left transition-colors"
            :class="{ 'cursor-pointer': selecting }"
            data-test="download-card-open"
            @click="openCard"
        >
            <!-- Placed against the card, so the picture runs its whole height, past the row under the text. -->
            <div
                class="absolute inset-y-0 left-0 w-28 overflow-hidden bg-zinc-200 dark:bg-slate-700 sm:w-36"
            >
                <img
                    v-if="artwork"
                    :src="artwork"
                    alt=""
                    class="h-full w-full object-cover"
                    data-test="download-card-artwork"
                />
                <!-- The blurred copy keeps the mark readable on any frame. -->
                <span
                    v-if="artwork"
                    class="pointer-events-none absolute inset-0 flex items-center justify-center"
                    aria-hidden="true"
                    data-test="download-card-play"
                >
                    <OverlayPlayIcon class="absolute h-9 w-9 text-white blur-sm" />
                    <OverlayPlayIcon class="relative h-9 w-9 text-white" />
                </span>
                <div v-if="!artwork" class="flex h-full w-full items-center justify-center">
                    <PlayIcon
                        class="h-8 w-8 text-zinc-400 dark:text-slate-500"
                        aria-hidden="true"
                    />
                </div>
                <input
                    v-if="selecting"
                    type="checkbox"
                    class="absolute left-2 top-2 h-6 w-6 cursor-pointer appearance-none rounded-md border-2 border-zinc-400 bg-white/80 shadow checked:border-yellow-500 checked:bg-yellow-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-yellow-500 dark:border-slate-400 dark:bg-slate-800/70 dark:checked:border-yellow-500 dark:checked:bg-yellow-500 dark:focus-visible:outline-yellow-400"
                    :checked="selected"
                    :aria-label="t('downloads.page.select_item', { title })"
                    data-test="download-card-select"
                    @change="emit('toggle')"
                />
                <!-- A box without the native look has no tick of its own. -->
                <CheckIcon
                    v-if="selecting && selected"
                    class="pointer-events-none absolute left-3 top-3 h-4 w-4 text-yellow-950"
                    aria-hidden="true"
                    data-test="download-card-check"
                />
            </div>

<<<<<<< Updated upstream
            <div
                class="ml-28 flex min-w-0 flex-1 flex-col justify-start gap-1 px-3 pt-2 sm:ml-36"
                :class="hasFooter ? 'pb-1' : 'pb-2'"
            >
                <div class="flex items-start gap-2" :class="{ 'pr-9': !selecting }">
                    <h3
                        class="line-clamp-2 min-w-0 font-semibold leading-snug text-zinc-800 dark:text-slate-50"
                    >
                        {{ title }}
                    </h3>
                </div>
                <!-- With a row below, the info sits against it instead of under the title. -->
                <div :class="{ 'mt-auto': hasFooter }">
                    <!-- The badge leads the wrapping line, so a second line starts under it. -->
                    <p
                        class="flex min-w-0 flex-wrap items-start gap-x-1 text-xs text-zinc-500 dark:text-slate-400"
                        data-test="download-card-info"
                    >
                        <DownloadBadge
                            :parent-id="entry.parentId"
                            :size="16"
                            :revoked="entry.status === 'revoked'"
                        />
                        <span
                            :class="
                                statusSpoken
                                    ? 'sr-only'
                                    : `text-zinc-700 after:ml-1 after:content-['·'] dark:text-slate-300`
                            "
                            data-test="download-card-status"
                        >
                            {{ statusText }}
                        </span>
                        <template v-if="transferring">
                            <span class="tabular-nums after:ml-1 after:content-['·']">
                                {{ percent }}%
                            </span>
                        </template>
                        <template v-else>
                            <span
                                class="after:ml-1 after:content-['·']"
                                data-test="download-card-selection"
                            >
                                {{ selectionText }}
                            </span>
                            <span
                                v-if="chapters"
                                class="after:ml-1 after:content-['·']"
                                data-test="download-card-chapters"
                            >
=======
            <div class="flex min-w-0 flex-1 flex-col justify-start gap-1 py-2 pr-3">
                <h3
                    class="line-clamp-2 font-semibold leading-snug text-zinc-800 dark:text-slate-50"
                >
                    {{ title }}
                </h3>
                <p
                    class="flex flex-wrap items-center gap-1.5 text-xs text-zinc-500 dark:text-slate-400"
                    data-test="download-card-selection"
                >
                
                <DownloadVolumeTag v-if="volumeKind" :kind="volumeKind" />

                    <ArrowDownTrayIcon
                        class="h-3.5 w-3.5 shrink-0 text-amber-500 dark:text-amber-400"
                        aria-hidden="true"
                    />
                    <template v-if="transferring">
                        <span class="font-medium text-zinc-700 dark:text-slate-200">{{ percent }}%</span>
                        <span aria-hidden="true">·</span>
                        <span class="tabular-nums" data-test="download-card-size">{{ sizeText }}</span>
                    </template>
                    <template v-else>
                        <span>{{ selectionText }}</span>
                        <template v-if="chapters">
                            <span aria-hidden="true">·</span>
                            <span data-test="download-card-chapters">
>>>>>>> Stashed changes
                                {{ t("downloads.page.chapters", chapters) }}
                            </span>
                        </template>
                        <span class="tabular-nums" data-test="download-card-size">
                            {{ sizeText }}
                        </span>
                    </p>
                </div>
            </div>
        </component>

        <div
            class="ml-28 flex flex-wrap items-center gap-2 px-3 sm:ml-36"
            :class="{ 'cursor-pointer pb-2': hasFooter }"
            data-test="download-card-footer"
            @click="tapFooter"
        >
            <DownloadVolumeTag v-if="volumeKind" :kind="volumeKind" />
            <DropdownMenu
                v-if="view.attention && !selecting"
                v-model:open="attentionOpen"
                placement="bottom-start"
                panel-class="max-w-56 !bg-zinc-100 !ring-zinc-950/15 dark:!bg-slate-600 dark:!ring-white/10"
                class="rounded-full [&>[role=button]:focus-visible]:outline [&>[role=button]:focus-visible]:outline-2 [&>[role=button]:focus-visible]:outline-offset-2 [&>[role=button]:focus-visible]:outline-yellow-500"
                @click.stop
            >
                <template #trigger>
                    <span
                        class="inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-xs font-medium transition-colors"
                        :class="
                            view.neutral
                                ? 'bg-zinc-500/10 text-zinc-700 dark:bg-slate-400/15 dark:text-slate-200 dark:[@media([@media(hover:hover)]:hover:hover)]:hover:bg-slate-400/25 [@media(hover:hover)]:hover:bg-zinc-500/20'
                                : 'bg-red-500/10 text-red-700 dark:bg-red-400/15 dark:text-red-300 dark:[@media([@media(hover:hover)]:hover:hover)]:hover:bg-red-400/25 [@media(hover:hover)]:hover:bg-red-500/20'
                        "
                        data-test="download-card-attention-toggle"
                    >
                        <InformationCircleIcon
                            v-if="view.neutral"
                            class="h-3.5 w-3.5"
                            aria-hidden="true"
                        />
                        <ExclamationTriangleIcon v-else class="h-3.5 w-3.5" aria-hidden="true" />
                        {{ t("downloads.page.attention.show") }}
                        <ChevronDownIcon
                            class="h-3.5 w-3.5 transition-transform"
                            :class="{ 'rotate-180': attentionOpen }"
                            aria-hidden="true"
                        />
                    </span>
                </template>
                <p
                    class="px-3 text-xs"
                    :class="
                        view.neutral
                            ? 'text-zinc-700 dark:text-zinc-50'
                            : 'text-red-700 dark:text-red-200'
                    "
                    role="status"
                    data-test="download-card-attention"
                >
                    {{ t(view.attention) }}
                </p>
            </DropdownMenu>
            <div
                v-if="hasActions"
                class="contents"
                role="group"
                :aria-label="t('downloads.page.actions', { title })"
            >
                <button
                    v-for="action in view.actions"
                    :key="action"
                    type="button"
                    class="inline-flex h-6 items-center justify-center gap-1 rounded-full text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-yellow-500 disabled:cursor-not-allowed disabled:opacity-50 dark:focus-visible:outline-yellow-400"
                    :class="[ACTION_STYLE[action], ICON_ONLY.has(action) ? 'w-8' : 'px-2.5']"
                    :disabled="busy"
                    :aria-label="t(ACTIONS[action].key)"
                    :title="t(ACTIONS[action].key)"
                    :data-test="`download-card-${action}`"
                    @click.stop="act(action)"
                >
                    <component :is="ACTIONS[action].icon" class="h-3.5 w-3.5" aria-hidden="true" />
                    <template v-if="!ICON_ONLY.has(action)">{{ t(ACTIONS[action].key) }}</template>
                </button>
            </div>
        </div>

        <span
            v-if="playing"
            class="pointer-events-none absolute bottom-3 right-3 text-xs font-medium text-yellow-700 dark:text-yellow-400"
            data-test="download-card-playing"
        >
            {{ t("downloads.page.playing") }}
        </span>

        <!-- Outside the card's own tap target: a button cannot hold another. -->
        <button
            v-if="!selecting"
            type="button"
            class="absolute right-1 top-0 flex h-10 w-10 items-center justify-center rounded-full text-zinc-500 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-yellow-500 active:bg-zinc-500/10 dark:text-slate-400 dark:[@media([@media(hover:hover)]:hover:hover)]:hover:text-slate-100 [@media(hover:hover)]:hover:bg-zinc-500/10 [@media(hover:hover)]:hover:text-zinc-800"
            :aria-label="t('downloads.page.manage', { title })"
            :title="t('downloads.page.manage', { title })"
            data-test="download-card-manage"
            @click="openWizard"
        >
            <Cog6ToothIcon class="h-5 w-5" aria-hidden="true" />
        </button>

        <div
            v-if="transferring"
            class="absolute inset-x-0 bottom-0 h-1 overflow-hidden bg-zinc-200 dark:bg-slate-600"
            role="progressbar"
            :aria-label="statusText"
            :aria-valuenow="percent"
            aria-valuemin="0"
            aria-valuemax="100"
            data-test="download-card-progress"
        >
            <div class="h-full bg-yellow-500" :style="{ width: `${percent}%` }" />
        </div>

        <MeteredConfirmDialog
            v-model:open="askingMetered"
            :bytes="remainingBytes(entry, liveProgress())"
            @confirm="resume(true)"
        />
    </article>
</template>
