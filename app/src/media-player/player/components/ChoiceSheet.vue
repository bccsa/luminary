<script setup lang="ts">
import { nextTick, onMounted, ref } from "vue";

/** One row, as the native player's `ChoiceMenu.Row`: a radio choice, or a switch when `toggle`. */
export type ChoiceSheetRow = {
    label: string;
    checked: boolean;
    toggle?: boolean;
    /** False dims the row and takes no tap. */
    enabled?: boolean;
    /** A line under the name. */
    detail?: string;
    /** Words at the row's end. */
    hint?: string;
};

/**
 * A short list of choices in the chapters drawer's shell, only as tall as its rows: the title, with the switch named
 * as it (Autoplay) at the header's end, then radio rows. A radio pick closes it; a switch flips and it stays.
 */
const props = withDefaults(
    defineProps<{
        title: string;
        rows: readonly ChoiceSheetRow[];
        open?: boolean;
        /** Accessible name of the close button. */
        closeLabel?: string;
    }>(),
    { open: true, closeLabel: "Close" },
);
const emit = defineEmits<{ pick: [index: number]; close: [] }>();

const el = ref<HTMLElement | null>(null);

function headToggle(): ChoiceSheetRow | undefined {
    const first = props.rows[0];
    return first?.toggle && first.label === props.title ? first : undefined;
}

function choose(index: number): void {
    const row = props.rows[index];
    if (!row || row.enabled === false) return;
    emit("pick", index);
    if (!row.toggle) emit("close");
}

function onKeydown(event: KeyboardEvent): void {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    emit("close");
}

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

onMounted(async () => {
    await nextTick();
    el.value?.focus({ preventScroll: true });
});
</script>

<template>
    <template v-if="open">
        <div
            class="lmpl-browse-scrim"
            aria-hidden="true"
            data-test="choiceSheetScrim"
            @pointerdown.stop
            @pointerup.stop
            @dblclick.stop
            @click.stop="emit('close')"
        ></div>
        <div
            ref="el"
            class="lmpl-browse lmpl-sheet-fit lmpl-choice"
            :class="{ 'lmpl-browse-dragging': dragFrom !== null }"
            :style="dragBy ? { transform: `translateY(${dragBy}px)` } : undefined"
            role="dialog"
            :aria-label="title"
            tabindex="-1"
            data-test="choiceSheet"
            @keydown="onKeydown"
            @pointerdown.stop
            @pointerup.stop
            @dblclick.stop
            @click.stop
        >
            <div
                class="lmpl-browse-grip"
                aria-hidden="true"
                @pointerdown="onGripDown"
                @pointermove="onGripMove"
                @pointerup="onGripUp"
                @pointercancel="onGripUp"
            >
                <span></span>
            </div>
            <div class="lmpl-choice-head">
                <h2 class="lmpl-choice-title">{{ title }}</h2>
                <button
                    v-if="headToggle()"
                    type="button"
                    role="switch"
                    class="lmpl-choice-toggle"
                    :aria-checked="headToggle()!.checked"
                    :aria-label="title"
                    data-test="choiceSheetSwitch"
                    @click="choose(0)"
                >
                    <span class="lmpl-afs-switch" aria-hidden="true"></span>
                </button>
                <button
                    type="button"
                    class="lmpl-browse-close"
                    :aria-label="closeLabel"
                    data-test="choiceSheetClose"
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
            <div v-if="rows.length > (headToggle() ? 1 : 0)" class="lmpl-choice-list">
                <template v-for="(row, index) in rows" :key="index">
                    <button
                        v-if="!(index === 0 && headToggle())"
                        type="button"
                        class="lmpl-choice-row"
                        :class="{ 'lmpl-choice-toggle': row.toggle }"
                        :role="row.toggle ? 'switch' : 'radio'"
                        :aria-checked="row.checked"
                        :disabled="row.enabled === false"
                        data-test="choiceSheetRow"
                        @click="choose(index)"
                    >
                        <span
                            v-if="!row.toggle"
                            class="lmpl-choice-radio"
                            aria-hidden="true"
                        ></span>
                        <span class="lmpl-choice-text">
                            <span class="lmpl-choice-label">{{ row.label }}</span>
                            <span v-if="row.detail" class="lmpl-choice-detail">{{
                                row.detail
                            }}</span>
                        </span>
                        <span v-if="row.hint" class="lmpl-afs-menuhint">{{ row.hint }}</span>
                        <span v-if="row.toggle" class="lmpl-afs-switch" aria-hidden="true"></span>
                    </button>
                </template>
            </div>
        </div>
    </template>
</template>
