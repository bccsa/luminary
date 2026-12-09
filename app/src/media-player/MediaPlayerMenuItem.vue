<script setup lang="ts">
/** One choice in the player's speed, language and subtitles menus: a radio row, as the player's choice menus. */
defineProps<{ label: string; selected: boolean }>();
defineEmits<{ pick: [] }>();
</script>

<template>
    <li>
        <button
            type="button"
            class="flex min-h-[38px] w-full items-center gap-2.5 px-3.5 py-1.5 text-left text-sm font-medium leading-5 text-zinc-900 hover:bg-zinc-900/5 dark:text-slate-50 dark:hover:bg-white/10"
            :aria-current="selected ? 'true' : undefined"
            @click="$emit('pick')"
        >
            <span
                class="box-border h-4 w-4 flex-shrink-0 rounded-full border-[1.5px]"
                :class="
                    selected
                        ? 'border-yellow-500 bg-yellow-500 shadow-[inset_0_0_0_2.5px_white] dark:shadow-[inset_0_0_0_2.5px_#1e293b]'
                        : 'border-zinc-400 dark:border-slate-500'
                "
                aria-hidden="true"
                data-test="mediaPlayerMenuRadio"
            ></span>
            <span class="truncate">{{ label }}</span>
        </button>
    </li>
</template>
