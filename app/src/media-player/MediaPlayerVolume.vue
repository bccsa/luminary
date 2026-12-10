<script setup lang="ts">
/**
 * Mute, and with a pointer over it the volume: a dropdown in the now-playing menus' style with minus, a slider and
 * plus, for a now-playing screen whose tools row has no volume of its own. Sits in that row as one of its tools.
 */
import { onBeforeUnmount, ref } from "vue";
import { useI18n } from "vue-i18n";
import { MinusIcon, PlusIcon } from "@heroicons/vue/20/solid";
import PlayerIcon from "./PlayerIcon.vue";

const props = defineProps<{ muted: boolean; volume: number }>();
const emit = defineEmits<{
    mute: [muted: boolean];
    volume: [volume: number];
    step: [direction: 1 | -1];
}>();
const { t } = useI18n();

const open = ref(false);
const root = ref<HTMLElement | null>(null);
let pointerInside = false;
// A drag on the slider carries the pointer off the card; it stays open until the drag ends.
let dragging = false;

function onEnter() {
    pointerInside = true;
    open.value = true;
}
function onLeave() {
    pointerInside = false;
    if (!dragging) open.value = false;
}
function endDrag() {
    window.removeEventListener("pointerup", endDrag);
    window.removeEventListener("pointercancel", endDrag);
    if (!dragging) return;
    dragging = false;
    if (!pointerInside) open.value = false;
}
function startDrag() {
    dragging = true;
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
}
onBeforeUnmount(endDrag);

function onFocusOut(event: FocusEvent) {
    if (dragging || pointerInside) return;
    if (!root.value?.contains(event.relatedTarget as Node | null)) open.value = false;
}
const level = () => (props.muted ? 0 : props.volume);
</script>

<template>
    <div
        ref="root"
        class="lmpl-afs-tool"
        @mouseenter="onEnter"
        @mouseleave="onLeave"
        @focusin="open = true"
        @focusout="onFocusOut"
    >
        <button
            type="button"
            class="lmpl-afs-toolcell"
            :aria-label="muted ? t('media_player.unmute') : t('media_player.mute')"
            :aria-pressed="muted"
            data-test="mediaPlayerVolumeMute"
            @click="emit('mute', !muted)"
        >
            <span class="lmpl-afs-toolbadge"></span>
            <PlayerIcon :name="muted ? 'volumeOff' : 'volumeHigh'" class="lmpl-afs-toolglyph" />
            <span class="lmpl-afs-toollabel">{{ t("media_player.volume") }}</span>
        </button>
        <!-- Padded below rather than spaced off, so the pointer crossing to the card stays over the tool. -->
        <div v-if="open" class="volume-pop" data-test="mediaPlayerVolume">
            <div
                class="lmpl-afs-menu volume-menu"
                role="group"
                :aria-label="t('media_player.volume')"
            >
                <div class="lmpl-afs-menutitle" aria-hidden="true">
                    {{ t("media_player.volume") }}
                </div>
                <div class="volume-row">
                    <button
                        type="button"
                        class="volume-step"
                        :aria-label="t('video_player.volume_down')"
                        data-test="mediaPlayerVolumeDown"
                        @click="emit('step', -1)"
                    >
                        <MinusIcon class="h-5 w-5" />
                    </button>
                    <input
                        type="range"
                        min="0"
                        max="1"
                        step="0.01"
                        class="volume-slider"
                        :style="{ '--level': `${level() * 100}%` }"
                        :value="level()"
                        :aria-label="t('media_player.volume')"
                        :aria-valuetext="`${Math.round(level() * 100)}%`"
                        data-test="mediaPlayerVolumeSlider"
                        @pointerdown="startDrag"
                        @input="emit('volume', Number(($event.target as HTMLInputElement).value))"
                    />
                    <button
                        type="button"
                        class="volume-step"
                        :aria-label="t('video_player.volume_up')"
                        data-test="mediaPlayerVolumeUp"
                        @click="emit('step', 1)"
                    >
                        <PlusIcon class="h-5 w-5" />
                    </button>
                </div>
            </div>
        </div>
    </div>
</template>

<style scoped>
.volume-pop {
    position: absolute;
    bottom: 100%;
    left: 50%;
    z-index: 5;
    padding-bottom: 8px;
    transform: translateX(-50%);
}

/* The menus' card, in the flow of its padded holder rather than placed over the tool itself. */
.volume-menu {
    position: static;
    min-width: 200px;
    overflow: visible;
    transform: none;
}

.volume-row {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px 8px 0;
}

.volume-step {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    padding: 0;
    border: 0;
    background: none;
    color: var(--lmpl-sheet-text);
    cursor: pointer;
}
.volume-step:active {
    color: var(--lmpl-sheet-hover-ink);
}
@media (hover: hover) {
    .volume-step:hover {
        color: var(--lmpl-sheet-hover-ink);
    }
}
.volume-step:focus-visible {
    outline: 2px solid var(--lmpl-sheet-accent);
    outline-offset: -2px;
    border-radius: 6px;
}

/* The level in the accent on the menus' track, as the quality menu's Data Saver switch is. */
.volume-slider {
    flex: 1;
    min-width: 0;
    height: 28px;
    margin: 0;
    appearance: none;
    background: transparent;
    cursor: pointer;
}
.volume-slider::-webkit-slider-runnable-track {
    height: 6px;
    border-radius: 9999px;
    background: linear-gradient(
        to right,
        var(--lmpl-sheet-accent) var(--level),
        var(--lmpl-sheet-track) var(--level)
    );
}
.volume-slider::-moz-range-track {
    height: 6px;
    border-radius: 9999px;
    background: linear-gradient(
        to right,
        var(--lmpl-sheet-accent) var(--level),
        var(--lmpl-sheet-track) var(--level)
    );
}
.volume-slider::-webkit-slider-thumb {
    width: 16px;
    height: 16px;
    margin-top: -5px;
    border: 0;
    border-radius: 50%;
    appearance: none;
    background: #fff;
    box-shadow:
        0 0 0 1px rgb(0 0 0 / 0.12),
        0 1px 3px rgb(0 0 0 / 0.3);
}
.volume-slider::-moz-range-thumb {
    width: 16px;
    height: 16px;
    border: 0;
    border-radius: 50%;
    background: #fff;
    box-shadow:
        0 0 0 1px rgb(0 0 0 / 0.12),
        0 1px 3px rgb(0 0 0 / 0.3);
}
.volume-slider:focus-visible {
    outline: 2px solid var(--lmpl-sheet-accent);
    outline-offset: 2px;
    border-radius: 9999px;
}
</style>
