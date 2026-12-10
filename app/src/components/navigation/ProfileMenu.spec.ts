import "fake-indexeddb/auto";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { mount, config } from "@vue/test-utils";
import ProfileMenu from "./ProfileMenu.vue";
import * as auth from "@/auth";
import { setActivePinia } from "pinia";
import { createTestingPinia } from "@pinia/testing";
import { ref, nextTick } from "vue";
import waitForExpect from "wait-for-expect";
import { mockLanguageDtoEng } from "@/tests/mockdata";
import { isConnected } from "luminary-shared";
import { useI18n } from "vue-i18n";
import { useNotificationStore } from "@/stores/notification";
import { isAuthPluginInstalled } from "@/auth";
import { AppUpdateKey } from "@/build-time/contracts/app-update/token";

const routePushMock = vi.hoisted(() => vi.fn());
vi.mock("vue-router", () => ({
    useRouter: vi.fn().mockImplementation(() => ({
        push: routePushMock,
    })),
}));

vi.mock("@/auth", async () => (await import("@/tests/mockAuth")).createAuthMock());

vi.mock("vue-i18n", () => ({
    useI18n: () => ({
        t: (key: string) => mockLanguageDtoEng.translations[key] || key,
    }),
}));

// @ts-expect-error
global.ResizeObserver = class FakeResizeObserver {
    observe() {}
    disconnect() {}
};

config.global.stubs.Teleport = true;

const openMenu = async (wrapper: any) => {
    await nextTick();
    await wrapper.find("button[name='profile-menu-btn']").trigger("click");
    await nextTick();
};

const closeMenu = async (wrapper: any) => {
    await nextTick();
    await wrapper.find("button[aria-label='Close menu']").trigger("click");
    await nextTick();
};

const isMenuOpen = async (wrapper: any) => {
    await nextTick();
    return wrapper.find("button[aria-label='Close menu']").exists();
};

describe("ProfileMenu", () => {
    beforeEach(() => {
        window.matchMedia = vi.fn().mockImplementation((query) => ({
            matches: query === "(prefers-color-scheme: dark)",
            media: query,
            onchange: null,
            addListener: vi.fn(),
            removeListener: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            dispatchEvent: vi.fn(),
        }));

        setActivePinia(createTestingPinia());
        isAuthPluginInstalled.value = true;
    });

    afterEach(() => {
        vi.clearAllMocks();
        isAuthPluginInstalled.value = false;
    });

    it("shows the user's name", async () => {
        (auth as any).useAuth.mockReturnValue({
            isAuthenticated: ref(true),
            user: {
                name: "Test Person",
            },
        });

        const wrapper = mount(ProfileMenu);

        // The name now lives in the slide-in panel header, not on the trigger.
        await openMenu(wrapper);

        expect(wrapper.html()).toContain("Test Person");
    });

    it("shows the modal when clicking the language button", async () => {
        const { t } = useI18n();

        (auth as any).useAuth.mockReturnValue({
            isAuthenticated: ref(false),
        });

        const wrapper = mount(ProfileMenu);

        await openMenu(wrapper);

        const languageItem = wrapper
            .findAll("span")
            .find((el) => el.text().includes(t("profile_menu.language")));
        expect(languageItem).toBeDefined();
        await languageItem!.trigger("click");

        expect(wrapper.html()).toContain(t("language.modal.title"));
    });

    it("closes the slide-in menu when a non-routed item is clicked", async () => {
        const { t } = useI18n();

        (auth as any).useAuth.mockReturnValue({
            isAuthenticated: ref(false),
        });

        const wrapper = mount(ProfileMenu);

        await openMenu(wrapper);
        expect(await isMenuOpen(wrapper)).toBe(true);

        const languageItem = wrapper
            .findAll("span")
            .find((el) => el.text().includes(t("profile_menu.language")));
        await languageItem!.trigger("click");

        await nextTick();
        expect(await isMenuOpen(wrapper)).toBe(false);
    });

    it("closes the slide-in menu from its close button", async () => {
        (auth as any).useAuth.mockReturnValue({
            isAuthenticated: ref(false),
        });

        const wrapper = mount(ProfileMenu);

        await openMenu(wrapper);
        await closeMenu(wrapper);

        expect(await isMenuOpen(wrapper)).toBe(false);
    });

    it("logs the user out after clicking logout", async () => {
        const logout = vi.fn();
        (auth as any).useAuth.mockReturnValue({
            isAuthenticated: ref(true),
            logout,
        });

        const wrapper = mount(ProfileMenu);

        isConnected.value = true;

        await openMenu(wrapper);

        const logoutButton = wrapper.findAll("button").find((b) => b.text() === "Logout");
        await logoutButton!.trigger("click");

        // accept on the dialog
        await wrapper.find("[data-test='modal-primary-button']").trigger("click");

        await waitForExpect(() => {
            expect(logout).toHaveBeenCalled();
        });
    });

    it("displays correct notification when logging in when offline", async () => {
        const login = vi.fn();
        (auth as any).useAuth.mockReturnValue({
            isAuthenticated: ref(false),
            loginWithRedirect: login,
        });

        const wrapper = mount(ProfileMenu);

        const notificationStore = useNotificationStore();

        isConnected.value = false;

        await openMenu(wrapper);

        const loginButton = wrapper.findAll("button").find((b) => b.text() === "Login");
        await loginButton!.trigger("click");
        await waitForExpect(() => {
            expect(login).not.toHaveBeenCalled();
            expect(notificationStore.addNotification).toHaveBeenCalled();
        });
    });

    it("displays correct notification when logging out when offline", async () => {
        const logout = vi.fn();
        (auth as any).useAuth.mockReturnValue({
            isAuthenticated: ref(true),
            logout,
        });

        const wrapper = mount(ProfileMenu);

        const notificationStore = useNotificationStore();

        isConnected.value = false;

        await openMenu(wrapper);

        const logoutButton = wrapper.findAll("button").find((b) => b.text() === "Logout");
        await logoutButton!.trigger("click");
        await waitForExpect(() => {
            expect(logout).not.toHaveBeenCalled();
            expect(notificationStore.addNotification).toHaveBeenCalled();
        });
    });

    it("offers an available update and applies it", async () => {
        (auth as any).useAuth.mockReturnValue({
            isAuthenticated: ref(false),
        });
        const applyUpdate = vi.fn();

        const wrapper = mount(ProfileMenu, {
            global: {
                provide: {
                    [AppUpdateKey as symbol]: {
                        installedVersion: ref("1.9.4"),
                        available: ref({ kind: "store", version: "2.0.0" }),
                        checkedAt: ref(Date.now()),
                        applyUpdate,
                    },
                },
            },
        });

        await openMenu(wrapper);

        const updateItem = wrapper.find("[data-test='menu-app-update']");
        expect(updateItem.text()).toBe("Update available");
        await updateItem.trigger("click");

        expect(applyUpdate).toHaveBeenCalledOnce();
        await nextTick();
        expect(await isMenuOpen(wrapper)).toBe(false);
    });

    it("has no update entry when the app is up to date", async () => {
        (auth as any).useAuth.mockReturnValue({
            isAuthenticated: ref(false),
        });

        const wrapper = mount(ProfileMenu, {
            global: {
                provide: {
                    [AppUpdateKey as symbol]: {
                        installedVersion: ref("2.0.0"),
                        available: ref(undefined),
                        checkedAt: ref(Date.now()),
                        applyUpdate: vi.fn(),
                    },
                },
            },
        });

        await openMenu(wrapper);

        expect(wrapper.find("[data-test='menu-app-update']").exists()).toBe(false);
    });
});
