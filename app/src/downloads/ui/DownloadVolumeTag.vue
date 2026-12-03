<script setup lang="ts">
import { useI18n } from "vue-i18n";
import { DevicePhoneMobileIcon } from "@heroicons/vue/16/solid";
import type { DownloadVolume } from "@/build-time/contracts/downloads/contract";

defineProps<{ kind: DownloadVolume["kind"] }>();

const { t } = useI18n();
</script>

<template>
    <span
        class="inline-flex items-center gap-1.5 self-start rounded-full bg-zinc-500/10 px-2.5 py-1 text-xs font-medium text-zinc-600 dark:bg-slate-400/15 dark:text-slate-400"
        data-test="download-card-volume"
    >
        <DevicePhoneMobileIcon v-if="kind === 'internal'" class="h-3.5 w-3.5" aria-hidden="true" />
        <!-- The icon set has no memory card. -->
        <svg
            v-else
            class="h-3.5 w-3.5"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.4"
            stroke-linejoin="round"
            stroke-linecap="round"
            aria-hidden="true"
        >
            <path d="M6 2h6.5v12h-9V4.5L6 2Z" />
            <path d="M7.5 4.5v2m2.5-2v2" />
        </svg>
        {{ t(kind === "internal" ? "downloads.storage.phone" : "downloads.storage.sd_card") }}
    </span>
</template>
