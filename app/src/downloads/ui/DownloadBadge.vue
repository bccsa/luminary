<script setup lang="ts">
import { computed, inject } from "vue";
import { useI18n } from "vue-i18n";
import { DownloadsKey } from "@/build-time/contracts/downloads/token";

type Props = {
    parentId: string;
    /** In px: 18 on a picture, 16 beside text, 20 at the end of a list row. */
    size?: 16 | 18 | 20;
    /** A revoked download has no mark on tiles; where it is listed, it is marked as a problem. */
    revoked?: boolean;
};
const props = withDefaults(defineProps<Props>(), { size: 18 });

const service = inject(DownloadsKey, undefined);
const { t } = useI18n();

// Read through its own computed, so a progress tick on another tile does not re-render this one.
const badge = computed(() =>
    props.revoked ? ({ state: "attention" } as const) : service?.badges.value.get(props.parentId),
);

const RING = 2 * Math.PI * 10;

const SIZES = { 16: "h-4 w-4", 18: "h-[18px] w-[18px] shadow", 20: "h-5 w-5" };

/** One shape for every state; only these colours tell them apart. */
const COLOURS = {
    progress: {
        disc: "fill-zinc-200 dark:fill-slate-700",
        arrow: "stroke-zinc-700 dark:stroke-slate-100",
    },
    downloaded: { disc: "fill-yellow-500", arrow: "stroke-yellow-950" },
    attention: { disc: "fill-red-600", arrow: "stroke-white" },
    unavailable: {
        disc: "fill-zinc-100 dark:fill-slate-800",
        arrow: "stroke-zinc-400 dark:stroke-slate-500",
    },
};

const label = computed(() => {
    const b = badge.value;
    if (!b) return "";
    switch (b.state) {
        case "progress":
            return t("downloads.badge.progress", { percent: b.percent });
        case "downloaded":
            return b.partial ? t("downloads.badge.partial") : t("downloads.badge.downloaded");
        case "attention":
            return t("downloads.badge.attention");
        case "unavailable":
            return t("downloads.badge.unavailable");
        default:
            return "";
    }
});
</script>

<template>
    <span
        v-if="badge && badge.state !== 'none'"
        role="img"
        :aria-label="label"
        :title="label"
        :data-state="badge.state"
        data-test="download-badge"
        class="inline-flex shrink-0 rounded-full"
        :class="SIZES[size]"
    >
        <svg class="h-full w-full" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="11" :class="COLOURS[badge.state].disc" />
            <circle
                v-if="badge.state === 'progress'"
                cx="12"
                cy="12"
                r="10"
                fill="none"
                stroke-width="2"
                stroke-linecap="round"
                class="stroke-yellow-500"
                transform="rotate(-90 12 12)"
                :stroke-dasharray="RING"
                :stroke-dashoffset="RING * (1 - badge.percent / 100)"
                data-test="download-badge-ring"
            />
            <path
                d="M12 6.5v8M8.5 11.5L12 15l3.5-3.5M7.5 18h9"
                fill="none"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                :class="COLOURS[badge.state].arrow"
            />
        </svg>
    </span>
</template>
