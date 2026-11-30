<script setup lang="ts">
import { computed, inject, ref, watch, type Component } from "vue";
import { useI18n } from "vue-i18n";
import { db, useDexieLiveQuery, type ContentDto } from "luminary-shared";
import {
    ArrowPathIcon,
    CheckIcon,
    ExclamationTriangleIcon,
    KeyIcon,
    MusicalNoteIcon,
    PauseIcon,
    PlayIcon,
    SignalIcon,
    StopIcon,
    TrashIcon,
} from "@heroicons/vue/20/solid";
import { PlayIcon as OverlayPlayIcon } from "@heroicons/vue/24/solid";
import LButton from "@/components/button/LButton.vue";
import LDialog from "@/components/common/LDialog.vue";
import { useNotificationStore } from "@/stores/notification";
import { DownloadsKey } from "@/build-time/contracts/downloads/token";
import type { DownloadEntry } from "@/build-time/contracts/downloads/contract";
import { contentFromSnapshot } from "../content";
import { displayedStatus, plannedBytes, remainingBytes, statusKey, storedBytes } from "../entries";
import { cardView, chapterCount, type CardAction } from "../page";
import { formatBytes } from "../texts";
import DownloadBadge from "./DownloadBadge.vue";
import DownloadVolumeTag from "./DownloadVolumeTag.vue";
import MeteredConfirmDialog from "./MeteredConfirmDialog.vue";

type Props = {
    entry: DownloadEntry;
    /** The list is choosing downloads to delete: a tap selects instead of opening the wizard. */
    selecting?: boolean;
    selected?: boolean;
    /** The player is playing this download: removing it stops playback first. */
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

/** Where the download is kept; said only on a device that has a card to tell it apart from. */
const volumeKind = computed(() => {
    const volumes = service?.storage.value?.volumes ?? [];
    if (!volumes.some((volume) => volume.kind === "card")) return undefined;
    return volumes.find((volume) => volume.id === props.entry.volumeId)?.kind;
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

/**
 * Opens the download wizard for this entry, as if its control had been tapped in the player: a tap on the
 * card manages the download instead of playing it. `selection` hints the wizard with what is already held.
 */
function openWizard() {
    if (props.selecting || !service) return;
    void service.openSheet(stored.value ?? contentFromSnapshot(props.entry), {
        context: "downloads",
        selection: props.entry.selection,
    });
}

// ---- actions ----------------------------------------------------------------------------------------------

const busy = ref(false);
const askingMetered = ref(false);
const confirmingRemove = ref(false);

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

async function remove() {
    confirmingRemove.value = false;
    await run(async () => {
        let result;
        try {
            [result] = await service!.remove([id.value], { stopPlaying: props.playing });
        } catch {
            result = undefined;
        }
        // The engine holds no such download: nothing of it is left on the device.
        if (result?.removed || result?.code === "unknown-download") return;
        useNotificationStore().addNotification({
            title:
                result?.code === "locked"
                    ? t("downloads.page.kept_playing", { title: title.value })
                    : t("downloads.page.remove_failed", { title: title.value }),
            state: result?.code === "locked" ? "info" : "error",
            type: "toast",
            timeout: 6000,
        });
    });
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
        case "remove":
            confirmingRemove.value = true;
            return;
    }
}

/** Whether anything shows under the text; removing sits in the card's corner. */
const hasFooter = computed(
    () =>
        Boolean(volumeKind.value) ||
        (!props.selecting && view.value.actions.some((action) => action !== "remove")),
);

const ACTIONS: Record<CardAction, { key: string; icon: Component }> = {
    fetchKey: { key: "downloads.page.fetch_key", icon: KeyIcon },
    useMobileData: { key: "downloads.page.use_mobile_data", icon: SignalIcon },
    resume: { key: "downloads.page.resume", icon: PlayIcon },
    retry: { key: "downloads.page.retry", icon: ArrowPathIcon },
    pause: { key: "downloads.page.pause", icon: PauseIcon },
    cancel: { key: "downloads.page.cancel", icon: StopIcon },
    remove: { key: "downloads.page.remove", icon: TrashIcon },
};
</script>

<template>
    <article
        class="relative flex min-h-24 flex-col overflow-hidden rounded-lg bg-white shadow transition-shadow hover:shadow-lg dark:bg-slate-800"
        :class="
            selecting && selected
                ? 'ring-2 ring-yellow-500 dark:ring-yellow-400'
                : 'ring-1 ring-zinc-950/10 dark:ring-white/10'
        "
        :aria-label="title"
        :data-download-id="entry.downloadId"
        :data-status="entry.status"
        data-test="download-card"
    >
        <component
            :is="selecting ? 'label' : 'button'"
            v-bind="selecting ? {} : { type: 'button' }"
            class="flex w-full flex-1 text-left transition-colors"
            :class="selecting ? 'cursor-pointer' : 'hover:bg-zinc-500/5'"
            data-test="download-card-open"
            @click="openWizard"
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
                <!-- Tells a video's picture from a sound's; the blurred copy keeps it readable on any frame. -->
                <span
                    v-if="artwork && entry.selection.kind === 'video'"
                    class="pointer-events-none absolute inset-0 flex items-center justify-center"
                    aria-hidden="true"
                    data-test="download-card-play"
                >
                    <OverlayPlayIcon class="absolute h-9 w-9 text-white blur-sm" />
                    <OverlayPlayIcon class="relative h-9 w-9 text-white" />
                </span>
                <div v-if="!artwork" class="flex h-full w-full items-center justify-center">
                    <component
                        :is="entry.selection.kind === 'audio' ? MusicalNoteIcon : PlayIcon"
                        class="h-8 w-8 text-zinc-400 dark:text-slate-500"
                        aria-hidden="true"
                    />
                </div>
                <input
                    v-if="selecting"
                    type="checkbox"
                    class="absolute left-2 top-2 h-6 w-6 cursor-pointer appearance-none rounded-full border-2 border-white bg-white/80 shadow ring-1 ring-zinc-950/20 checked:border-yellow-500 checked:bg-yellow-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-yellow-500 dark:border-slate-300 dark:bg-slate-800/70 dark:checked:border-yellow-400 dark:checked:bg-yellow-400 dark:focus-visible:outline-yellow-400"
                    :checked="selected"
                    :aria-label="t('downloads.page.select_item', { title })"
                    data-test="download-card-select"
                    @change="emit('toggle')"
                />
                <!-- A box without the native look has no tick of its own. -->
                <CheckIcon
                    v-if="selecting && selected"
                    class="pointer-events-none absolute left-3 top-3 h-4 w-4 text-white"
                    aria-hidden="true"
                    data-test="download-card-check"
                />
            </div>

            <div class="ml-28 flex min-w-0 flex-1 flex-col justify-start gap-1 px-3 py-2 sm:ml-36">
                <h3
                    class="line-clamp-2 font-semibold leading-snug text-zinc-800 dark:text-slate-50"
                    :class="{ 'pr-9': !selecting }"
                >
                    {{ title }}
                </h3>
                <div class="flex items-center gap-1" :class="{ 'pr-9': !selecting }">
                    <DownloadBadge
                        :parent-id="entry.parentId"
                        :size="16"
                        :revoked="entry.status === 'revoked'"
                    />
                    <p
                        class="flex min-w-0 flex-wrap items-center gap-x-1 text-xs text-zinc-500 dark:text-slate-400"
                        data-test="download-card-info"
                    >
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
                                {{ t("downloads.page.chapters", chapters) }}
                            </span>
                        </template>
                        <span class="tabular-nums" data-test="download-card-size">
                            {{ sizeText }}
                        </span>
                        <span
                            v-if="playing"
                            class="text-yellow-700 dark:text-yellow-400"
                            data-test="download-card-playing"
                        >
                            {{ t("downloads.page.playing") }}
                        </span>
                    </p>
                </div>
                <p
                    v-if="view.attention"
                    class="flex items-start gap-1 text-xs"
                    :class="
                        view.neutral
                            ? 'text-zinc-600 dark:text-slate-400'
                            : 'text-red-700 dark:text-red-400'
                    "
                    role="status"
                    data-test="download-card-attention"
                >
                    <ExclamationTriangleIcon
                        v-if="!view.neutral"
                        class="mt-px h-3.5 w-3.5 shrink-0"
                        aria-hidden="true"
                    />
                    {{ t(view.attention) }}
                </p>
            </div>
        </component>

        <div
            class="ml-28 flex flex-wrap items-center gap-2 px-3 sm:ml-36"
            :class="{ 'pb-2': hasFooter }"
        >
            <DownloadVolumeTag v-if="volumeKind" :kind="volumeKind" />
            <div
                v-if="!selecting && view.actions.length"
                class="contents"
                role="group"
                :aria-label="t('downloads.page.actions', { title })"
            >
                <template v-for="action in view.actions" :key="action">
                    <button
                        v-if="action === 'remove'"
                        type="button"
                        class="absolute right-1 top-1 flex h-10 w-10 items-center justify-center rounded-full text-zinc-500 transition-colors hover:bg-zinc-500/10 hover:text-zinc-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-yellow-500 disabled:opacity-50 dark:text-slate-400 dark:hover:text-slate-100"
                        :disabled="busy"
                        :aria-label="t(ACTIONS.remove.key)"
                        :title="t(ACTIONS.remove.key)"
                        data-test="download-card-remove"
                        @click="act(action)"
                    >
                        <TrashIcon class="h-5 w-5" aria-hidden="true" />
                    </button>
                    <LButton
                        v-else
                        size="sm"
                        :icon="ACTIONS[action].icon"
                        :disabled="busy"
                        :data-test="`download-card-${action}`"
                        @click="act(action)"
                    >
                        {{ t(ACTIONS[action].key) }}
                    </LButton>
                </template>
            </div>
        </div>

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
        <LDialog
            v-model:open="confirmingRemove"
            :title="t('downloads.page.remove_title')"
            :description="
                playing
                    ? t('downloads.page.remove_playing_message', { title })
                    : t('downloads.page.remove_message', { title })
            "
            :primary-action="remove"
            :primary-button-text="
                playing
                    ? t('downloads.page.remove_playing_confirm')
                    : t('downloads.page.remove_confirm')
            "
            :secondary-action="() => (confirmingRemove = false)"
            :secondary-button-text="t('downloads.page.dialog_cancel')"
            context="danger"
        />
    </article>
</template>
