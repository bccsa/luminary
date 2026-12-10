import { computed, onBeforeUnmount, ref, type Ref } from "vue";
import { createVerticalDrag, SETTLE_EASING, sheetCloses } from "./dragGesture";

/** Native's sheet slide (`NowPlayingRules.SLIDE_MS`). */
export const SHEET_SLIDE_MS = 300;

/**
 * A bottom sheet that follows a drag down, as the native sheets do: from its header at any time, from its list once
 * that is at its top. Let go past a quarter of its height or flung down, it slides out and `close` runs; otherwise
 * it springs back.
 */
export function useSheetDrag(
    sheet: Ref<HTMLElement | null>,
    close: () => void,
    scrollerSelector: string,
) {
    const offset = ref(0);
    const dragging = ref(false);
    const leaving = ref(false);
    let leaveTimer: ReturnType<typeof setTimeout> | undefined;

    const scrollerOf = (target: EventTarget | null): HTMLElement | null =>
        target instanceof Element ? target.closest<HTMLElement>(scrollerSelector) : null;

    const drag = createVerticalDrag({
        claim: (dy, target) => {
            if (dy <= 0 || leaving.value) return false;
            const scroller = scrollerOf(target);
            return !scroller || scroller.scrollTop <= 0;
        },
        scroller: scrollerOf,
        move: (dy) => {
            dragging.value = true;
            offset.value = Math.max(0, dy);
        },
        end: ({ dy, velocity, lifted }) => {
            dragging.value = false;
            const height = sheet.value?.offsetHeight || window.innerHeight;
            if (lifted && sheetCloses(dy, velocity, height)) slideOut(height);
            else offset.value = 0;
        },
    });

    /** Out through the foot from wherever it is, then closed: an element that is removed cannot slide. */
    function slideOut(height = sheet.value?.offsetHeight || window.innerHeight): void {
        leaving.value = true;
        offset.value = height;
        clearTimeout(leaveTimer);
        leaveTimer = setTimeout(() => {
            leaving.value = false;
            offset.value = 0;
            close();
        }, SHEET_SLIDE_MS);
    }

    onBeforeUnmount(() => {
        clearTimeout(leaveTimer);
        drag.dispose();
    });

    const style = computed(() => ({
        transform: offset.value ? `translateY(${offset.value}px)` : undefined,
        transition: dragging.value ? "none" : `transform ${SHEET_SLIDE_MS}ms ${SETTLE_EASING}`,
    }));

    return { offset, dragging, leaving, style, slideOut, pointer: drag.pointer, touch: drag.touch };
}
