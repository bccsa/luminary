import { afterEach, describe, expect, it, vi } from "vitest";
import { createVerticalDrag, sheetCloses, type DragEnd } from "../ui/dragGesture";

type Pointer = Partial<PointerEvent> & { timeStamp: number };
const ev = (type: string, clientY: number, timeStamp: number, extra: Partial<PointerEvent> = {}) =>
    ({
        type,
        pointerId: 1,
        pointerType: "mouse",
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX: 100,
        clientY,
        timeStamp,
        target: null,
        currentTarget: el,
        ...extra,
    }) as Pointer as PointerEvent;

const el = document.createElement("div");
el.setPointerCapture = vi.fn();

function setup(options: { claim?: (dy: number) => boolean } = {}) {
    const moves: number[] = [];
    const ends: DragEnd[] = [];
    const drag = createVerticalDrag({
        ...options,
        move: (dy) => moves.push(dy),
        end: (result) => ends.push(result),
    });
    return { drag, moves, ends };
}

afterEach(() => {
    vi.clearAllMocks();
});

describe("createVerticalDrag", () => {
    it("follows the pointer only once past the slop, and captures it then", () => {
        const { drag, moves } = setup();
        drag.pointer.onPointerdown(ev("pointerdown", 100, 0));
        drag.pointer.onPointermove(ev("pointermove", 105, 16));
        expect(moves).toEqual([]);
        expect(el.setPointerCapture).not.toHaveBeenCalled();
        drag.pointer.onPointermove(ev("pointermove", 130, 32));
        expect(moves).toEqual([30]);
        expect(el.setPointerCapture).toHaveBeenCalledWith(1);
    });

    it("reports the release speed over the last stretch of motion", () => {
        const { drag, ends } = setup();
        drag.pointer.onPointerdown(ev("pointerdown", 100, 0));
        drag.pointer.onPointermove(ev("pointermove", 120, 100));
        drag.pointer.onPointermove(ev("pointermove", 220, 150));
        drag.pointer.onPointerup(ev("pointerup", 220, 160));
        expect(ends).toHaveLength(1);
        expect(ends[0]!.lifted).toBe(true);
        expect(ends[0]!.dy).toBe(120);
        expect(ends[0]!.velocity).toBeCloseTo(2, 5);
    });

    it("ends as a cancel when a mouse moves with no button down: the release was lost", () => {
        const { drag, moves, ends } = setup();
        drag.pointer.onPointerdown(ev("pointerdown", 100, 0));
        drag.pointer.onPointermove(ev("pointermove", 160, 50));
        drag.pointer.onPointermove(ev("pointermove", 140, 80, { buttons: 0 }));
        expect(ends).toEqual([expect.objectContaining({ lifted: false })]);
        drag.pointer.onPointermove(ev("pointermove", 300, 100, { buttons: 0 }));
        expect(moves).toEqual([60]);
    });

    it("ends as a cancel when the capture is lost or the window loses focus", () => {
        const { drag, ends } = setup();
        drag.pointer.onPointerdown(ev("pointerdown", 100, 0));
        drag.pointer.onPointermove(ev("pointermove", 160, 50));
        drag.pointer.onLostpointercapture(ev("lostpointercapture", 160, 60));
        expect(ends).toEqual([expect.objectContaining({ lifted: false })]);

        drag.pointer.onPointerdown(ev("pointerdown", 100, 100));
        drag.pointer.onPointermove(ev("pointermove", 160, 150));
        window.dispatchEvent(new Event("blur"));
        expect(ends).toHaveLength(2);
        expect(ends[1]!.lifted).toBe(false);
    });

    it("leaves a sideways press, and one it does not claim, alone", () => {
        const { drag, moves } = setup({ claim: (dy) => dy > 0 });
        drag.pointer.onPointerdown(ev("pointerdown", 100, 0));
        drag.pointer.onPointermove(ev("pointermove", 102, 16, { clientX: 140 }));
        drag.pointer.onPointermove(ev("pointermove", 160, 32));
        expect(moves).toEqual([]);
        drag.pointer.onPointerdown(ev("pointerdown", 100, 100));
        drag.pointer.onPointermove(ev("pointermove", 60, 116));
        drag.pointer.onPointermove(ev("pointermove", 160, 132));
        expect(moves).toEqual([]);
    });

    it("swallows the click that follows a drag's release, but not a tap's", async () => {
        const { drag } = setup();
        const click = vi.fn();
        document.body.addEventListener("click", click);
        drag.pointer.onPointerdown(ev("pointerdown", 100, 0));
        drag.pointer.onPointermove(ev("pointermove", 160, 50));
        drag.pointer.onPointerup(ev("pointerup", 160, 60));
        document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        expect(click).not.toHaveBeenCalled();
        await new Promise((resolve) => setTimeout(resolve, 0));
        drag.pointer.onPointerdown(ev("pointerdown", 100, 100));
        drag.pointer.onPointerup(ev("pointerup", 100, 110));
        document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        expect(click).toHaveBeenCalledTimes(1);
        document.body.removeEventListener("click", click);
    });
});

describe("sheetCloses", () => {
    it("closes past a quarter of the height or on a fling down, as native does", () => {
        expect(sheetCloses(101, 0, 400)).toBe(true);
        expect(sheetCloses(99, 0, 400)).toBe(false);
        expect(sheetCloses(20, 1.2, 400)).toBe(true);
        expect(sheetCloses(-50, 3, 400)).toBe(false);
    });
});
