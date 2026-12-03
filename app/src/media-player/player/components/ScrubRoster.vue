<script setup lang="ts">
import { computed } from "vue";
import type { ThumbnailSpriteCue } from "@luminary-media-converter/player-web";
import { rosterTileBox } from "../ui/scrubPreview";
import { frameIsBright, frameToneVersion } from "../ui/frameTone";
import type { WaveBar } from "../ui/waveform";
import ScrubWaveform from "./ScrubWaveform.vue";

/**
 * The strip of frames shown under the timeline while it is held: the stretch of the video around the
 * playhead, sliding past a marker that stays under the pointer.
 *
 * Each frame is a crop of a sprite sheet: a window the size of the crop, stretched over its whole tile as the
 * native strips draw one, so the frames meet edge to edge. A tile without a cue yet stays dark rather than leaving a hole.
 */
const props = defineProps<{
    tiles: { key: string; left: number; width?: number; cue: ThumbnailSpriteCue | null }[];
    /** Each frame's width and the roster's height, in px. */
    tileWidth: number;
    height: number;
    /** Where the marker sits, in px from the roster's left. */
    markerX: number;
    /** Gap, in px, between the player's bottom edge and the roster's. */
    bottom: number;
    /** A pinned roster: it takes the pointer (to be dragged). A press outside it closes it. */
    interactive?: boolean;
    /** The sound's waveform over the frames, at their scale, blended in. */
    waveBars?: WaveBar[] | null;
    /** The strip's left edge and width, in px; the full width when omitted. */
    left?: number;
    stripWidth?: number;
}>();

const pixelRatio = () => (typeof window === "undefined" ? 1 : window.devicePixelRatio || 1);

/** Slid into place rather than laid out: the strip moves every frame while the video plays under it. */
function tileStyle(tile: { left: number; width?: number }) {
    const width = tile.width ?? props.tileWidth;
    const { x } = rosterTileBox(tile.left, width, props.height, { w: 0, h: 0 }, pixelRatio());
    return {
        transform: `translate3d(${x}px, 0, 0)`,
        width: `${width}px`,
        height: `${props.height}px`,
    };
}

function frameStyle(cue: ThumbnailSpriteCue, tileWidth: number) {
    if (!cue.w || !cue.h) {
        return {
            width: "100%",
            height: "100%",
            backgroundImage: `url("${cue.spriteUrl}")`,
            backgroundSize: "cover",
            backgroundPosition: "center",
        };
    }
    // A stretched end frame is scaled up to cover its wider tile and cropped top and bottom, not squashed.
    const stretched = tileWidth > props.tileWidth;
    const cover = Math.max(props.height / cue.h, tileWidth / cue.w);
    const { scaleX, scaleY } = stretched
        ? { scaleX: cover, scaleY: cover }
        : rosterTileBox(0, props.tileWidth, props.height, cue);
    const lift = stretched ? `translateY(${-(cue.h * cover - props.height) / 2}px) ` : "";
    return {
        width: `${cue.w}px`,
        height: `${cue.h}px`,
        backgroundImage: `url("${cue.spriteUrl}")`,
        backgroundPosition: `-${cue.x}px -${cue.y}px`,
        backgroundRepeat: "no-repeat",
        transform: `${lift}scale(${scaleX}, ${scaleY})`,
        transformOrigin: "top left",
    };
}

const rosterStyle = computed(() => ({
    bottom: `${props.bottom}px`,
    height: `${props.height}px`,
    ...(props.stripWidth
        ? { left: `${props.left ?? 0}px`, right: "auto", width: `${props.stripWidth}px` }
        : {}),
}));

const markerStyle = computed(() => ({ left: `${props.markerX}px` }));

/** The tiles bright enough under the wave that it is drawn dark over them. */
const brightTiles = computed(() => {
    void frameToneVersion.value;
    if (!props.waveBars?.length) return [];
    return props.tiles
        .filter((tile) => tile.cue && frameIsBright(tile.cue))
        .map((tile) => ({ left: tile.left, width: tile.width ?? props.tileWidth }));
});
</script>

<template>
    <div
        class="lmpl-roster"
        :class="{ 'lmpl-roster-interactive': interactive }"
        :style="rosterStyle"
        :aria-hidden="interactive ? undefined : 'true'"
    >
        <div
            v-for="tile in tiles"
            :key="tile.key"
            class="lmpl-roster-tile"
            :style="tileStyle(tile)"
        >
            <div
                v-if="tile.cue"
                class="lmpl-roster-frame"
                :style="frameStyle(tile.cue, tile.width ?? tileWidth)"
            ></div>
        </div>
        <ScrubWaveform
            v-if="waveBars?.length"
            over-frames
            :bars="waveBars"
            :marker-x="markerX"
            :height="height"
            :bright="brightTiles"
        />
        <div class="lmpl-roster-vignette"></div>
        <div class="lmpl-roster-marker" :style="markerStyle"></div>
    </div>
</template>
