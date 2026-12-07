<script setup lang="ts">
import { computed, inject } from "vue";
import { useI18n } from "vue-i18n";
import { DownloadsKey } from "@/build-time/contracts/downloads/token";
import type { DownloadVolume } from "@/build-time/contracts/downloads/contract";
import { formatBytes } from "../texts";

const service = inject(DownloadsKey, undefined);
const { t, locale } = useI18n();

const storage = computed(() => service?.storage.value ?? null);
const hasCard = computed(() => Boolean(storage.value?.volumes.some((v) => v.kind === "card")));

const size = (bytes: number) => formatBytes(bytes, locale.value);

/** The share of the volume that downloads take, as a percentage; anything stored stays visible. */
function share(volume: DownloadVolume): number {
    if (volume.downloadsBytes <= 0 || volume.totalBytes <= 0) return 0;
    return Math.min(100, Math.max(1, (100 * volume.downloadsBytes) / volume.totalBytes));
}

/** One line per volume. A card that is out has a line only while it keeps downloads. */
const lines = computed(() =>
    (storage.value?.volumes ?? []).flatMap((volume) => {
        const held = volume.mounted
            ? 0
            : (service?.entries.value.filter((e) => e.volumeId === volume.id).length ?? 0);
        if (!volume.mounted && held === 0) return [];
        const name =
            volume.kind === "card"
                ? t("downloads.storage.sd_card")
                : t(hasCard.value ? "downloads.storage.phone" : "downloads.storage.internal");
        return [{ volume, name, held }];
    }),
);
</script>

<template>
    <section
        v-if="service && storage"
        class="mx-auto flex max-w-5xl flex-col gap-2.5 px-4 py-3 text-xs"
        :aria-label="t('downloads.storage.title')"
        data-test="downloads-storage"
    >
        <div
            v-for="{ volume, name, held } in lines"
            :key="volume.id"
            :data-test="`downloads-storage-${volume.id}`"
        >
            <p v-if="!volume.mounted" class="text-zinc-600 dark:text-slate-400">
                {{ t("downloads.storage.card_out", { count: held }) }}
            </p>
            <template v-else>
                <p class="flex flex-wrap justify-between gap-x-3">
                    <span class="font-semibold text-zinc-900 dark:text-slate-100">
                        {{ name }}
                    </span>
                    <span class="tabular-nums text-zinc-600 dark:text-slate-400">
                        {{
                            t("downloads.storage.summary", {
                                used: size(volume.downloadsBytes),
                                free: size(volume.freeBytes),
                            })
                        }}
                    </span>
                </p>
                <div
                    class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-zinc-300 dark:bg-slate-700"
                    aria-hidden="true"
                >
                    <div
                        class="h-full bg-yellow-500"
                        :style="{ width: `${share(volume)}%` }"
                        data-test="downloads-storage-bar"
                    />
                </div>
            </template>
        </div>
    </section>
</template>
