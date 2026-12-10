/**
 * A vertical drag that follows the pointer as the native player's sheets and mini player do: it starts past a small
 * slop, belongs to the gesture once started (pointer capture), reports the release speed for a fling, and cannot be
 * left hanging when the release never arrives (a mouse moving with no button down, a lost capture, the window
 * losing focus).
 *
 * Mouse, pen and touch outside a scrolling list come through Pointer Events. A touch that starts in a list comes
 * through Touch Events instead, so a pull down on a list at its top can take the gesture from the browser's scroll.
 */

/** How far the pointer moves before a press becomes a drag. */
export const DRAG_SLOP_PX = 8;
/** The stretch of motion the release speed is read over. */
const SPEED_WINDOW_MS = 100;
/** Native's ease-out for a sheet or bar sliding to rest (`PathInterpolator(0, 0, 0.2, 1)`). */
export const SETTLE_EASING = "cubic-bezier(0, 0, 0.2, 1)";

export interface DragEnd {
    /** Down is positive, from where the press landed. */
    dy: number;
    /** Px per ms at release, down positive. */
    velocity: number;
    /** False when the gesture was cancelled or lost rather than let go. */
    lifted: boolean;
}

export interface VerticalDragOptions {
    slop?: number;
    /**
     * Once past the slop, whether this drag is the gesture's: `dy` is signed (down positive). Unclaimed, the press is
     * left alone for the rest of its life.
     */
    claim?: (dy: number, target: EventTarget | null) => boolean;
    /** The list a touch scrolls, if the press started in one; its touches come through Touch Events. */
    scroller?: (target: EventTarget | null) => HTMLElement | null;
    move: (dy: number) => void;
    end: (result: DragEnd) => void;
}

interface Sample {
    t: number;
    y: number;
}

export function createVerticalDrag(options: VerticalDragOptions) {
    const slop = options.slop ?? DRAG_SLOP_PX;
    let press: { id: number | "touch"; x: number; y: number; el: Element | null } | null = null;
    let active = false;
    let lastDy = 0;
    let samples: Sample[] = [];

    function sample(t: number, y: number): void {
        samples.push({ t, y });
        while (samples.length > 2 && t - samples[0]!.t > SPEED_WINDOW_MS) samples.shift();
    }
    function velocity(): number {
        const first = samples[0];
        const last = samples[samples.length - 1];
        if (!first || !last || last.t <= first.t) return 0;
        return (last.y - first.y) / (last.t - first.t);
    }

    function begin(
        id: number | "touch",
        x: number,
        y: number,
        t: number,
        el: Element | null,
    ): void {
        press = { id, x, y, el };
        active = false;
        lastDy = 0;
        samples = [{ t, y }];
        window.addEventListener("blur", cancel);
    }

    /** True while the drag is (now) the gesture's. */
    function track(x: number, y: number, t: number, target: EventTarget | null): boolean {
        if (!press) return false;
        const dy = y - press.y;
        const dx = x - press.x;
        if (!active) {
            if (Math.abs(dy) <= slop || Math.abs(dy) <= Math.abs(dx)) {
                if (Math.abs(dx) > slop && Math.abs(dx) > Math.abs(dy)) release(false);
                return false;
            }
            if (options.claim && !options.claim(dy, target)) {
                release(false);
                return false;
            }
            active = true;
        }
        sample(t, y);
        lastDy = dy;
        options.move(dy);
        return true;
    }

    function release(lifted: boolean): void {
        if (!press) return;
        const was = active;
        press = null;
        active = false;
        window.removeEventListener("blur", cancel);
        if (was) {
            suppressNextClick();
            options.end({ dy: lastDy, velocity: velocity(), lifted });
        }
    }

    /** Ends a drag whose release will never come: it springs back. */
    function cancel(): void {
        release(false);
    }

    // The click a browser sends after a drag's release would land on whatever the press started on.
    function suppressNextClick(): void {
        const swallow = (event: Event) => {
            event.stopPropagation();
            event.preventDefault();
        };
        window.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
    }

    function viaTouch(event: PointerEvent): boolean {
        return event.pointerType === "touch" && !!options.scroller?.(event.target);
    }

    const pointer = {
        onPointerdown(event: PointerEvent): void {
            if (event.pointerType === "mouse" && event.button !== 0) return;
            if (viaTouch(event)) return;
            begin(
                event.pointerId,
                event.clientX,
                event.clientY,
                event.timeStamp,
                event.currentTarget as Element | null,
            );
        },
        onPointermove(event: PointerEvent): void {
            if (!press || press.id !== event.pointerId) return;
            // No button is down any more: the release went somewhere this never heard of.
            if (event.pointerType === "mouse" && event.buttons === 0) return release(false);
            const wasActive = active;
            if (!track(event.clientX, event.clientY, event.timeStamp, event.target)) return;
            if (!wasActive) {
                try {
                    press?.el?.setPointerCapture?.(event.pointerId);
                } catch {
                    // A pointer already released cannot be captured; its pointerup follows.
                }
            }
        },
        onPointerup(event: PointerEvent): void {
            if (!press || press.id !== event.pointerId) return;
            release(true);
        },
        onPointercancel(event: PointerEvent): void {
            if (!press || press.id !== event.pointerId) return;
            release(false);
        },
        onLostpointercapture(event: PointerEvent): void {
            if (active && press?.id === event.pointerId) release(false);
        },
    };

    let touchScroller: HTMLElement | null = null;
    const touch = {
        onTouchstart(event: TouchEvent): void {
            const t = event.touches[0];
            touchScroller = options.scroller?.(event.target) ?? null;
            if (!t || event.touches.length > 1 || !touchScroller) return;
            begin("touch", t.clientX, t.clientY, event.timeStamp, null);
        },
        onTouchmove(event: TouchEvent): void {
            if (!press || press.id !== "touch") return;
            const t = event.touches[0];
            if (!t) return;
            // A list already scrolled takes the gesture; at its top, a pull down is the drag's.
            if (!active && touchScroller && touchScroller.scrollTop > 0) return release(false);
            if (track(t.clientX, t.clientY, event.timeStamp, event.target) && event.cancelable)
                event.preventDefault();
        },
        onTouchend(): void {
            if (press?.id === "touch") release(true);
        },
        onTouchcancel(): void {
            if (press?.id === "touch") release(false);
        },
    };

    return {
        pointer,
        touch,
        cancel,
        /** Whether a drag is under way. */
        isActive: () => active,
        dispose(): void {
            window.removeEventListener("blur", cancel);
            press = null;
            active = false;
        },
    };
}

/** Whether a sheet let go after a drag of `dy` at `velocity` closes: a quarter of its height, or a fling down. */
export function sheetCloses(dy: number, velocity: number, height: number): boolean {
    return dy > 0 && (dy > height * 0.25 || velocity > SHEET_FLING_PX_PER_MS);
}
/** Native's 1000 dp/s. */
export const SHEET_FLING_PX_PER_MS = 1;
