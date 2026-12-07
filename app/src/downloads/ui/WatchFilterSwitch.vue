<script setup lang="ts">
import { computed, inject } from "vue";
import { useI18n } from "vue-i18n";
import { DownloadsKey } from "@/build-time/contracts/downloads/token";

/** Only downloaded items show. */
const downloadedOnly = defineModel<boolean>({ default: false });

const service = inject(DownloadsKey, undefined);
const { t } = useI18n();

const count = computed(() => service?.playableParentIds.value.size ?? 0);

const options = [
    { value: false, key: "downloads.watch_filter.all", test: "all" },
    { value: true, key: "downloads.watch_filter.downloaded", test: "downloaded" },
] as const;
</script>

<template>
    <div
        role="radiogroup"
        :aria-label="t('downloads.watch_filter.label')"
        class="flex flex-wrap gap-2"
        data-test="watch-filter-switch"
    >
        <button
            v-for="option in options"
            :key="option.test"
            type="button"
            role="radio"
            :aria-checked="downloadedOnly === option.value"
            :data-test="`watch-filter-${option.test}`"
            class="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm transition-colors"
            :class="
                downloadedOnly === option.value
                    ? 'bg-zinc-100 text-yellow-700 ring-1 ring-yellow-700/50 dark:bg-slate-700 dark:text-yellow-400 dark:ring-yellow-400/50'
                    : 'bg-zinc-100 text-zinc-700 hover:bg-zinc-200 dark:bg-slate-700 dark:text-slate-300 dark:hover:bg-slate-600'
            "
            @click="downloadedOnly = option.value"
        >
            <svg
                v-if="option.value"
                class="h-4 w-4 shrink-0"
                viewBox="0 0 24 24"
                aria-hidden="true"
            >
                <circle cx="12" cy="12" r="11" class="fill-yellow-500" />
                <path
                    d="M12 6.5v8M8.5 11.5L12 15l3.5-3.5M7.5 18h9"
                    fill="none"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    class="stroke-yellow-950"
                />
            </svg>
            <span data-test="watch-filter-label">{{ t(option.key) }}</span>
            <span
                v-if="option.value && count > 0"
                class="tabular-nums text-zinc-500 dark:text-slate-400"
                data-test="watch-filter-count"
                >{{ count }}</span
            >
        </button>
    </div>
</template>
