<script setup lang="ts">
import { computed } from "vue";
import type { GroupDto } from "luminary-shared";
import { XMarkIcon } from "@heroicons/vue/24/outline";
import LButton from "@/components/button/LButton.vue";
import type { AccessPair, EffectiveAccess } from "../effectiveAccess";

const props = defineProps<{
    access: EffectiveAccess;
    groupId: string;
    groupById: Map<string, GroupDto>;
}>();

const emit = defineEmits<{
    (e: "select", groupId: string): void;
    (e: "close"): void;
}>();

const name = (id: string) => props.groupById.get(id)?.name || id;

// The accessor reaching on through its own access is not worth naming as a "via"
const route = (pair: AccessPair) => {
    const via = pair.vias.filter((id) => id !== pair.target && id !== pair.accessor).map(name);
    if (pair.vias.includes(pair.target)) return "Direct";
    return via.length ? `Via ${via.join(", ")}` : "Inherited";
};

const toRows = (pairs: AccessPair[], groupOf: (pair: AccessPair) => string) =>
    pairs
        .map((pair) => ({ id: groupOf(pair), name: name(groupOf(pair)), route: route(pair) }))
        .sort((a, b) => a.name.localeCompare(b.name));

const holders = computed(() =>
    toRows(
        props.access.pairs.filter((pair) => pair.target === props.groupId),
        (pair) => pair.accessor,
    ),
);
const reaches = computed(() =>
    toRows(
        props.access.pairs.filter((pair) => pair.accessor === props.groupId),
        (pair) => pair.target,
    ),
);

// The second list only matters for groups that hold the access themselves
const sections = computed(() =>
    [
        {
            key: "holders",
            title: `Has this access to ${name(props.groupId)}`,
            rows: holders.value,
        },
        {
            key: "reaches",
            title: `${name(props.groupId)} has this access to`,
            rows: reaches.value,
        },
    ].filter((section) => section.key === "holders" || section.rows.length),
);
</script>

<template>
    <aside
        class="pointer-events-auto flex max-h-full w-80 flex-col overflow-hidden rounded-md bg-white text-sm shadow-lg ring-1 ring-zinc-200 dark:bg-slate-800 dark:ring-slate-700"
        data-test="graph-access-panel"
        @click.stop
        @pointerdown.stop
        @wheel.stop
    >
        <div
            class="flex items-center justify-between border-b border-zinc-100 px-3 py-2 dark:border-slate-700"
        >
            <span class="truncate font-semibold text-zinc-900 dark:text-zinc-100">
                {{ name(groupId) }}
            </span>
            <LButton variant="tertiary" size="sm" :icon="XMarkIcon" @click="emit('close')" />
        </div>
        <div class="flex-1 overflow-y-auto px-3 py-2">
            <section v-for="section in sections" :key="section.key" class="mb-3 last:mb-0">
                <h3 class="mb-1 text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                    {{ section.title }}
                </h3>
                <p v-if="!section.rows.length" class="text-xs italic text-zinc-400">No groups</p>
                <ul v-else class="flex flex-col">
                    <li v-for="row in section.rows" :key="row.id">
                        <button
                            type="button"
                            class="flex w-full flex-col rounded px-2 py-1 text-left hover:bg-zinc-100 dark:hover:bg-slate-700"
                            @click="emit('select', row.id)"
                        >
                            <span class="text-zinc-900 dark:text-zinc-100">{{ row.name }}</span>
                            <span class="text-xs text-zinc-500 dark:text-zinc-400">
                                {{ row.route }}
                            </span>
                        </button>
                    </li>
                </ul>
            </section>
        </div>
    </aside>
</template>
