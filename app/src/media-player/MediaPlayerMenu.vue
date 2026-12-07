<script setup lang="ts">
/**
 * A short list of choices that opens just above the button it belongs to: the parent is `relative`, and
 * the list takes the button's left edge and only the width its choices need. Drawn as the player's choice
 * menus are, a card in the app's light or dark colours with a bold title over radio rows.
 */
defineProps<{ title?: string }>();
</script>

<template>
    <div
        class="absolute bottom-full left-0 z-10 mb-2 w-max min-w-[176px] max-w-[280px] rounded-md bg-white pb-2 pt-1 shadow-xl ring-1 ring-zinc-900/5 dark:bg-slate-800 dark:ring-white/10"
        data-test="mediaPlayerMenu"
    >
        <p
            v-if="title"
            class="truncate pb-1.5 pl-3.5 pr-3 pt-2 text-sm font-bold leading-5 text-zinc-900 dark:text-slate-50"
            data-test="mediaPlayerMenuTitle"
        >
            {{ title }}
        </p>
        <ul class="whitespace-nowrap">
            <slot />
        </ul>
    </div>
</template>
