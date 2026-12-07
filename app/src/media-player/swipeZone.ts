/** Below the status bar, this much more is left to the system's pull-down: a press there never draws the player down. */
export const SWIPE_TOP_DEAD_ZONE_PX = 24;

/** Whether a press `clientY` px from the top may start pulling the player down, under a safe area `safeTop` px tall. */
export function swipeMayStartAt(clientY: number, safeTop: number): boolean {
    return clientY >= safeTop + SWIPE_TOP_DEAD_ZONE_PX;
}

/** The top safe-area inset as the browser gives it to CSS; 0 where there is none. */
export function safeAreaTop(): number {
    if (typeof document === "undefined" || !document.body) return 0;
    const probe = document.createElement("div");
    probe.style.cssText =
        "position:fixed;top:0;left:0;width:0;height:env(safe-area-inset-top, 0px);visibility:hidden;pointer-events:none";
    document.body.appendChild(probe);
    const height = probe.getBoundingClientRect().height;
    probe.remove();
    return height;
}
