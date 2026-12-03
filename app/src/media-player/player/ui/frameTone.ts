import { ref } from "vue";
import type { ThumbnailSpriteCue } from "@luminary-media-converter/player-web";
import { WAVE_BRIGHT_LUMA, WAVE_OVER_FRAMES_HEIGHT, frameLuma } from "./waveform";

/** Bumped as each frame's brightness arrives, so a strip drawn before it redraws. */
export const frameToneVersion = ref(0);

const SAMPLE_W = 6;
const SAMPLE_H = 4;
/** null: unreadable (or still loading its sheet), which counts as dark. */
const lumas = new Map<string, number | null>();
const sheets = new Map<string, Promise<HTMLImageElement | null>>();

const keyOf = (cue: ThumbnailSpriteCue) => `${cue.spriteUrl}#${cue.x},${cue.y},${cue.w},${cue.h}`;

function sheet(url: string): Promise<HTMLImageElement | null> {
    let pending = sheets.get(url);
    if (!pending) {
        pending = new Promise((resolve) => {
            if (typeof Image === "undefined") return resolve(null);
            const image = new Image();
            image.crossOrigin = "anonymous";
            image.onload = () => resolve(image);
            image.onerror = () => resolve(null);
            image.src = url;
        });
        sheets.set(url, pending);
    }
    return pending;
}

/** The band of the frame the wave stands over, its bottom part, sampled small. */
function measure(image: HTMLImageElement, cue: ThumbnailSpriteCue): number | null {
    try {
        const canvas = document.createElement("canvas");
        canvas.width = SAMPLE_W;
        canvas.height = SAMPLE_H;
        const context = canvas.getContext("2d");
        if (!context) return null;
        const w = cue.w || image.naturalWidth;
        const h = cue.h || image.naturalHeight;
        const band = h * WAVE_OVER_FRAMES_HEIGHT;
        context.drawImage(image, cue.x, cue.y + h - band, w, band, 0, 0, SAMPLE_W, SAMPLE_H);
        return frameLuma(context.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data);
    } catch {
        return null;
    }
}

/** Whether the wave should be drawn dark over this frame; false until its brightness is known. */
export function frameIsBright(cue: ThumbnailSpriteCue): boolean {
    const key = keyOf(cue);
    if (!lumas.has(key)) {
        lumas.set(key, null);
        void sheet(cue.spriteUrl).then((image) => {
            const luma = image ? measure(image, cue) : null;
            lumas.set(key, luma);
            if (luma !== null && luma > WAVE_BRIGHT_LUMA) frameToneVersion.value++;
        });
    }
    const luma = lumas.get(key);
    return luma != null && luma > WAVE_BRIGHT_LUMA;
}
