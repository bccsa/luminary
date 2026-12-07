import { describe, expect, it } from "vitest";
import { SWIPE_TOP_DEAD_ZONE_PX, swipeMayStartAt } from "../swipeZone";

describe("swipeMayStartAt", () => {
    it("leaves a press under the status bar to the system", () => {
        expect(swipeMayStartAt(10, 44)).toBe(false);
        expect(swipeMayStartAt(44 + SWIPE_TOP_DEAD_ZONE_PX - 1, 44)).toBe(false);
    });

    it("lets a press below the dead zone pull the player down", () => {
        expect(swipeMayStartAt(44 + SWIPE_TOP_DEAD_ZONE_PX, 44)).toBe(true);
        expect(swipeMayStartAt(SWIPE_TOP_DEAD_ZONE_PX, 0)).toBe(true);
    });
});
