import "fake-indexeddb/auto";
import { describe, it, expect, vi, beforeEach } from "vitest";
import BasePage from "./BasePage.vue";
import { mount, VueWrapper } from "@vue/test-utils";
import { ref, nextTick } from "vue";
import waitForExpect from "wait-for-expect";
import { useNotificationStore } from "@/stores/notification";
import { createPinia, setActivePinia } from "pinia";
import { mockLanguageDtoEng } from "@/tests/mockdata";
import { useMobileChromeAutoHide } from "@/composables/useMobileChromeAutoHide";
import NotificationBannerManager from "@/components/notifications/NotificationBannerManager.vue";

const currentRouteMock = ref({ fullPath: `/` });
const routeReplaceMock = vi.fn();

vi.mock("vue-i18n", () => ({
    useI18n: () => ({
        t: (key: string) => mockLanguageDtoEng.translations[key] || key,
    }),
}));

vi.mock("vue-router", async (importOriginal) => {
    const actual = await importOriginal();
    return {
        // @ts-expect-error
        ...actual,
        useRouter: vi.fn().mockImplementation(() => ({
            currentRoute: currentRouteMock,
            replace: routeReplaceMock,
        })),
    };
});

describe("BasePage", () => {
    let wrapper: VueWrapper;

    beforeEach(() => {
        const pinia = createPinia();
        setActivePinia(pinia);

        wrapper = mount(BasePage, {
            global: {
                plugins: [pinia],
            },
        });
    });

    it("focuses main element on ArrowDown keypress", async () => {
        const mainEl = wrapper.find("main");
        const focusSpy = vi.spyOn(mainEl.element, "focus");

        document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));

        expect(focusSpy).toHaveBeenCalled();
    });

    it("focuses main element on ArrowUp keypress", async () => {
        const mainEl = wrapper.find("main");
        const focusSpy = vi.spyOn(mainEl.element, "focus");

        document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp" }));

        expect(focusSpy).toHaveBeenCalled();
    });

    it("does not focus main element on other key presses", async () => {
        const mainEl = wrapper.find("main");
        const focusSpy = vi.spyOn(mainEl.element, "focus");

        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

        expect(focusSpy).not.toHaveBeenCalled();
    });

    it("removes keydown listener on unmount", () => {
        const removeEventSpy = vi.spyOn(document, "removeEventListener");
        wrapper.unmount();
        expect(removeEventSpy).toHaveBeenCalledWith("keydown", expect.any(Function));
    });

    it("scopes the measured top-bar height to its own page and ignores detached readings", async () => {
        const observed: Array<() => void> = [];
        vi.stubGlobal(
            "ResizeObserver",
            class {
                constructor(cb: () => void) {
                    observed.push(cb);
                }
                observe() {}
                disconnect() {}
            },
        );
        let height = 90;
        const rectSpy = vi
            .spyOn(HTMLElement.prototype, "getBoundingClientRect")
            .mockImplementation(() => ({ height }) as DOMRect);

        const page = mount(BasePage, { global: { plugins: [createPinia()] } });
        await nextTick();
        const root = page.element as HTMLElement;

        expect(root.style.getPropertyValue("--top-bar-h")).toBe("90px");
        expect(document.documentElement.style.getPropertyValue("--top-bar-h")).toBe("");

        // A cached page's bar measures 0 once its DOM is detached.
        height = 0;
        observed.at(-1)!();
        await nextTick();
        expect(root.style.getPropertyValue("--top-bar-h")).toBe("90px");

        page.unmount();
        rectSpy.mockRestore();
        vi.unstubAllGlobals();
    });

    it("keeps the top-bar height while the chrome is hidden, so the content does not move", async () => {
        const observed: Array<() => void> = [];
        vi.stubGlobal(
            "ResizeObserver",
            class {
                constructor(cb: () => void) {
                    observed.push(cb);
                }
                observe() {}
                disconnect() {}
            },
        );
        let height = 99;
        const rectSpy = vi
            .spyOn(HTMLElement.prototype, "getBoundingClientRect")
            .mockImplementation(() => ({ height }) as DOMRect);
        const chrome = useMobileChromeAutoHide();
        chrome.reset();

        const page = mount(BasePage, { global: { plugins: [createPinia()] } });
        await nextTick();
        const published = () => (page.element as HTMLElement).style.getPropertyValue("--top-bar-h");

        // The status bar goes with the chrome, and the top bar loses its inset.
        chrome.hidden.value = true;
        height = 74;
        observed.at(-1)!();
        expect(published()).toBe("99px");

        // A change measured with the bars showing is followed.
        chrome.hidden.value = false;
        observed.at(-1)!();
        expect(published()).toBe("74px");

        page.unmount();
        rectSpy.mockRestore();
        vi.unstubAllGlobals();
    });

    it("shows whether notification is displayed and visible", async () => {
        const notificationStore = useNotificationStore();

        notificationStore.addNotification({
            id: "test",
            title: "Test Title",
            description: "Test Description",
            state: "info",
            type: "banner",
        });

        await nextTick();

        const bannerManager = wrapper.findComponent(NotificationBannerManager);

        await waitForExpect(() => {
            expect(bannerManager.html()).toContain("Test Title");
            expect(wrapper.html()).toContain("Test Description");
        });
    });

    it("keeps the desktop banner at page width on desktopTopBar pages that are not articles", () => {
        const page = mount(BasePage, { props: { desktopTopBar: true } });

        const managers = page.findAllComponents(NotificationBannerManager);
        expect(managers).toHaveLength(1);
        expect(managers[0].classes()).not.toContain("lg:hidden");
        expect(page.find(".lg\\:max-w-3xl").exists()).toBe(false);
        page.unmount();
    });

    it("lines the desktop banner up with the article column on article pages", () => {
        const page = mount(BasePage, { props: { desktopTopBar: true, articleWidthBanner: true } });

        const articleColumn = page.find(".lg\\:max-w-3xl");
        expect(articleColumn.findComponent(NotificationBannerManager).exists()).toBe(true);
        page.unmount();
    });
});
