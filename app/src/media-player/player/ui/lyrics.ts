import type { LyricCue, LyricSpan } from "@luminary-media-converter/player-web";

export {
    activeLyric,
    cuesToLyrics,
    lyricSpeaker,
    lyricText,
    type LyricCue,
    type LyricSpan,
} from "@luminary-media-converter/player-web";

/** Who to name above line `index`: its speaker, once the line before was someone else's or no one's. */
export function speakerAbove(lines: readonly LyricCue[], index: number): string | undefined {
    const speaker = lines[index]?.speaker;
    return speaker && speaker !== lines[index - 1]?.speaker ? speaker : undefined;
}

/** A span's words are still to be sung at `time`: after an inline timestamp the clock has not reached. */
export function spanAhead(span: LyricSpan, time: number | undefined): boolean {
    return time !== undefined && span.at !== undefined && span.at > time;
}

/** How many lines of text out of view the lit line must be before the way back to it is offered. */
export const LYRIC_ARROW_LINES = 3;

/** Where a line of the lyrics sits, and the stretch of the list in view, in px down the list. */
export interface LyricView {
    rowTop: number;
    rowBottom: number;
    viewTop: number;
    viewHeight: number;
    /** The height of one line of text, the unit "out of view" is counted in. */
    lineHeight: number;
}

/**
 * Which way the lit line lies from what the viewer has scrolled to: "up" or "down" once it is
 * {@link LYRIC_ARROW_LINES} lines of text or more out of view, else null.
 */
export function lyricArrow(view: LyricView): "up" | "down" | null {
    const slack = view.lineHeight * LYRIC_ARROW_LINES;
    if (view.rowBottom < view.viewTop - slack) return "up";
    if (view.rowTop > view.viewTop + view.viewHeight + slack) return "down";
    return null;
}
