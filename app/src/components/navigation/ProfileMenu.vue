<script setup lang="ts">
import {
    ChevronDownIcon,
    ChevronUpIcon,
    UserIcon,
    ArrowRightEndOnRectangleIcon,
    ArrowLeftEndOnRectangleIcon,
    HeartIcon as FilledHeartIcon,
    Cog6ToothIcon as FilledCog6ToothIcon,
} from "@heroicons/vue/20/solid";
import { Bars3Icon as Bars3IconSolid } from "@heroicons/vue/24/solid";
import ThemeSelectorModal from "./ThemeSelectorModal.vue";
import { useRouter } from "vue-router";
import { computed, onMounted, ref, useId, type ComputedRef } from "vue";
import {
    ArrowDownTrayIcon,
    ShieldCheckIcon,
    HeartIcon,
    Bars3Icon,
    Cog6ToothIcon,
    LanguageIcon,
    SunIcon,
    ChevronRightIcon,
} from "@heroicons/vue/24/outline";
import LanguageModal from "@/components/navigation/LanguageModal.vue";
import { appLanguageAsRef, isMobileScreen } from "@/globalConfig";
import {
    showPrivacyPolicyModal,
    useAuthWithPrivacyPolicy,
} from "@/composables/useAuthWithPrivacyPolicy";
import { useI18n } from "vue-i18n";
import { isConnected } from "luminary-shared";
import { useNotificationStore, type Notification } from "@/stores/notification";
import LDialog from "../common/LDialog.vue";
import LToggle from "../form/LToggle.vue";
import DropdownMenu from "../common/DropdownMenu.vue";
import { getNavigationItems } from "./navigationItems";
import { useSearchOverlay } from "@/composables/useSearchOverlay";
import { useAppUpdate } from "@/composables/useAppUpdate";

type Trigger = "avatar" | "bars" | "sidebar" | "panel";
type Props = {
    trigger?: Trigger;
};

const props = withDefaults(defineProps<Props>(), {
    trigger: "avatar",
});

const { user, logout, loginWithRedirect, isAuthenticated } = useAuthWithPrivacyPolicy();
const router = useRouter();

const showThemeSelector = ref(false);
const showLanguageModal = ref(false);
const showLogoutDialog = ref(false);
const forceReauthOnNextLogin = ref(true);
const menuOpen = ref(false);
const isMounted = ref(false);

// The side panel opens and closes with CSS only: a hidden checkbox (this id) holds the state,
// the trigger and the close toggle/backdrop are <label>s pointing at it, and the panel
// slides in through Tailwind's `peer-checked:`. `menuOpen` is just kept in sync with the
// checkbox (v-model) so the existing `close()` calls keep working.
// The mobile menu is split in two so it also works with JavaScript off and is never trapped
// inside the transformed bottom-bar wrapper: `trigger="bars"` renders only the "Menu" tab label
// (MobileMenu.vue) and `trigger="panel"` renders the checkbox + panel (App.vue, outside the
// wrapper). Both point at the one static id below, which is why it is not generated.
const uid = useId();
const toggleId = props.trigger === "avatar" ? `profile-menu-${uid}` : "mobile-menu-toggle";
const close = () => (menuOpen.value = false);

onMounted(() => {
    isMounted.value = true;
});

const { t } = useI18n();
const menuLabel = computed(() => t("profile_menu.title"));

const navigationItems = computed(() => getNavigationItems(t));
const { isSearchOpen, openSearch } = useSearchOverlay();
const { isUpdateAvailable, applyUpdate } = useAppUpdate();
const isItemActive = (routeActive: boolean) => routeActive && !isSearchOpen.value;

// The search modal is desktop-only; mobile gets the /search page, as from the bottom menu.
const onSearchClick = () => {
    if (isMobileScreen.value) router.push({ name: "search" });
    else openSearch();
};

const showOfflineNotification = () => {
    useNotificationStore().addNotification({
        id: "no-internet-connection-logout",
        title: t("profile_menu.logout.offline_notification_title"),
        description: t("profile_menu.logout.offline_notification"),
        type: "toast",
        state: "error",
    } as Notification);
};

const confirmLogout = async () => {
    if (!isConnected.value) {
        showLogoutDialog.value = false;
        showOfflineNotification();
        return;
    }
    // Close now, not after logout(): a real IdP redirect unloads the page
    // anyway, and if the redirect fails the dialog shouldn't stay stuck open.
    showLogoutDialog.value = false;
    // logout() already clears local state in the right order — don't call
    // clearAuthCache() here first, or it turns logout() into a no-op.
    await logout({ forceReauthOnNextLogin: forceReauthOnNextLogin.value });
    forceReauthOnNextLogin.value = false;
};

const handleLogout = () => {
    if (!isConnected.value) {
        showOfflineNotification();
        return;
    }
    showLogoutDialog.value = true;
};

const handleLogin = () => {
    if (isConnected.value) {
        loginWithRedirect();
        return;
    }
    useNotificationStore().addNotification({
        id: "no-internet-connection-login",
        title: t("profile_menu.login.offline_notification_title"),
        description: t("profile_menu.login.offline_notification"),
        type: "toast",
        state: "error",
    } as Notification);
};

type NavigationItems = {
    name: string;
    language?: string;
    icon: any;
    action: () => void;
};

const commonNavigation: ComputedRef<NavigationItems[]> = computed(() => {
    const updateItem: NavigationItems[] = isUpdateAvailable.value
        ? [
              {
                  name: t("profile_menu.update_available"),
                  icon: ArrowDownTrayIcon,
                  action: applyUpdate,
              },
          ]
        : [];

    return [
        ...updateItem,
        {
            name: t("profile_menu.settings"),
            icon: Cog6ToothIcon,
            action: () => router.push({ name: "settings" }),
        },
        {
            name: t("profile_menu.theme"),
            icon: SunIcon,
            action: () => (showThemeSelector.value = true),
        },
        {
            name: t("profile_menu.language"),
            language: appLanguageAsRef.value?.name,
            icon: LanguageIcon,
            action: (): void => {
                showLanguageModal.value = true;
            },
        },
        {
            name: t("profile_menu.activity"),
            icon: HeartIcon,
            action: () => router.push({ name: "activity" }),
        },
    ];
});

const privacyPolicyNavigationItem = computed((): NavigationItems => ({
    name: t("profile_menu.privacy_policy"),
    icon: ShieldCheckIcon,
    action: () => (showPrivacyPolicyModal.value = true),
}));

const userNavigation = computed(() => {
    const authItem = isAuthenticated.value
        ? {
              name: t("profile_menu.logout"),
              icon: ArrowRightEndOnRectangleIcon,
              action: () => {
                  if (isConnected.value) {
                      showLogoutDialog.value = true;
                      return;
                  }
                  showOfflineNotification();
              },
          }
        : {
              name: t("profile_menu.login"),
              icon: ArrowLeftEndOnRectangleIcon,
              action: () => {
                  if (isConnected.value) {
                      loginWithRedirect();
                      return;
                  }
                  useNotificationStore().addNotification({
                      id: "no-internet-connection-login",
                      title: t("profile_menu.login.offline_notification_title"),
                      description: t("profile_menu.login.offline_notification"),
                      type: "toast",
                      state: "error",
                  } as Notification);
              },
          };

    return [...commonNavigation.value, privacyPolicyNavigationItem.value, authItem];
});

const sidebarNavigation = computed(() =>
    userNavigation.value.filter(
        (item) =>
            item.name !== t("profile_menu.settings") && item.name !== t("profile_menu.activity"),
    ),
);
</script>

<template>
    <!-- Trigger: avatar in the top-right (desktop account-menu convention) -->
    <label
        v-if="trigger === 'avatar'"
        :for="toggleId"
        role="button"
        tabindex="0"
        name="profile-menu-btn"
        aria-label="Open user menu"
        class="-m-1.5 flex cursor-pointer items-center gap-1 rounded-md px-2 py-1.5 hover:bg-zinc-200 dark:hover:bg-slate-600"
        @keydown.enter.space.prevent="menuOpen = !menuOpen"
    >
        <img
            v-if="isAuthenticated && user?.picture"
            class="h-8 w-8 rounded-full bg-slate-50"
            :src="user.picture"
            alt=""
        />
        <div
            v-else
            class="flex h-8 w-8 items-center justify-center rounded-full bg-zinc-300 dark:bg-slate-600"
        >
            <UserIcon class="h-5 w-5 text-zinc-600 dark:text-slate-100" />
        </div>
        <component
            :is="menuOpen ? ChevronUpIcon : ChevronDownIcon"
            class="h-5 w-5 text-zinc-400 dark:text-slate-100"
            aria-hidden="true"
        />
    </label>

    <!-- Trigger: sidebar row — avatar + name, full width, for the desktop left sidebar -->
    <DropdownMenu
        v-else-if="trigger === 'sidebar'"
        v-model:open="menuOpen"
        placement="top-start"
        class="w-full"
        panel-class="w-56"
    >
        <template #trigger>
            <div
                class="flex w-full items-center gap-3 rounded-md px-1 py-1.5 hover:bg-zinc-200 dark:hover:bg-slate-700"
                aria-label="Open user menu"
            >
                <img
                    v-if="isAuthenticated && user?.picture"
                    class="h-8 w-8 flex-shrink-0 rounded-full bg-slate-50"
                    :src="user.picture"
                    alt=""
                />
                <div
                    v-else
                    class="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-zinc-300 dark:bg-slate-600"
                >
                    <UserIcon class="h-5 w-5 text-zinc-600 dark:text-slate-100" />
                </div>
                <span
                    class="flex-1 truncate text-left text-sm font-medium text-zinc-700 dark:text-slate-100"
                >
                    {{ isAuthenticated ? user?.name || user?.email : t("profile_menu.title") }}
                </span>
                <component
                    :is="menuOpen ? ChevronUpIcon : ChevronDownIcon"
                    class="h-4 w-4 flex-shrink-0 text-zinc-400 dark:text-slate-400"
                    aria-hidden="true"
                />
            </div>
        </template>

        <div class="py-1">
            <button
                v-for="item in sidebarNavigation"
                :key="item.name"
                type="button"
                class="flex w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-left text-sm text-zinc-900 hover:bg-zinc-50 dark:text-white dark:hover:bg-slate-600"
                @click="
                    item.action();
                    menuOpen = false;
                "
            >
                <component
                    :is="item.icon"
                    class="h-5 w-5 flex-shrink-0 text-zinc-500 dark:text-slate-300"
                    aria-hidden="true"
                />
                <div class="flex flex-col leading-none">
                    {{ item.name }}
                    <span
                        v-if="'language' in item && item.language"
                        class="mt-1 text-xs text-zinc-500 dark:text-slate-300"
                    >
                        {{ item.language }}
                    </span>
                </div>
            </button>
        </div>
    </DropdownMenu>

    <!-- Trigger: bars + "Menu" tab on the mobile bottom bar (matches the other tabs) -->
    <label
        v-else-if="trigger === 'bars'"
        :for="toggleId"
        role="button"
        tabindex="0"
        name="profile-menu-btn"
        aria-label="Open user menu"
        class="flex min-w-0 flex-1 basis-0 cursor-pointer flex-col items-center gap-0.5 rounded-md px-0.5 py-1"
        @keydown.enter.space.prevent="($event.currentTarget as HTMLElement).click()"
    >
        <!-- Open/closed look comes from the checkbox via :has(), not from script. -->
        <Bars3Icon
            class="h-6 w-6 text-zinc-400 dark:text-slate-200 [body:has(#mobile-menu-toggle:checked)_&]:hidden"
        />
        <Bars3IconSolid
            class="hidden h-6 w-6 text-yellow-600 dark:text-yellow-500 [body:has(#mobile-menu-toggle:checked)_&]:block"
        />
        <span
            class="max-w-full truncate text-xs font-medium tracking-tight text-zinc-600 dark:text-slate-100 [body:has(#mobile-menu-toggle:checked)_&]:text-yellow-700 dark:[body:has(#mobile-menu-toggle:checked)_&]:text-yellow-400"
        >
            {{ menuLabel }}
        </span>
    </label>

    <!-- Slide-in panel, pure CSS. The mobile-menu panel (trigger="panel") is rendered in place by
         App.vue, outside the transformed bottom-bar wrapper, with no mount gate and no Teleport,
         so it is in the HTML and works with JavaScript off. The avatar panel is still teleported
         to <body> once mounted. The wrapper div keeps `peer` from reaching other instances'
         panels. -->
    <Teleport
        v-if="trigger === 'panel' || (trigger === 'avatar' && isMounted)"
        to="body"
        :disabled="trigger === 'panel'"
    >
        <div :class="trigger === 'avatar' ? '' : 'lg:hidden'">
            <input
                :id="toggleId"
                v-model="menuOpen"
                type="checkbox"
                class="peer sr-only"
                tabindex="-1"
                aria-hidden="true"
            />

            <!-- Backdrop — tapping it unchecks the box and closes the panel -->
            <label
                :for="toggleId"
                aria-hidden="true"
                class="invisible fixed inset-0 z-[60] cursor-pointer bg-black/40 opacity-0 transition-[opacity,visibility] duration-300 peer-checked:visible peer-checked:opacity-100"
            />

            <!-- Panel -->
            <div
                class="invisible fixed inset-y-0 right-0 z-[61] flex w-56 max-w-[70vw] translate-x-full flex-col border-l border-zinc-200 bg-zinc-100 transition-[transform,visibility] duration-300 ease-out peer-checked:visible peer-checked:translate-x-0 dark:border-slate-700 dark:bg-slate-800"
            >
                <!-- Close toggle — mirrors the desktop sidebar's collapse button, on the
                     left edge since this panel slides in from the right -->
                <label
                    :for="toggleId"
                    role="button"
                    aria-label="Close menu"
                    class="absolute left-0 top-1/2 z-20 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-zinc-300 bg-white text-zinc-600 shadow-md transition-colors hover:bg-zinc-50 hover:text-zinc-800 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-300 dark:hover:bg-slate-600 dark:hover:text-slate-100"
                >
                    <ChevronRightIcon class="h-4 w-4 translate-x-0.5" aria-hidden="true" />
                </label>

                <div class="flex-1 overflow-y-auto overflow-x-hidden scrollbar-hide">
                    <div class="flex flex-col gap-1 p-3">
                        <!-- Primary nav items -->
                        <RouterLink
                            v-for="item in navigationItems.slice(0, -1)"
                            :key="item.name"
                            :to="item.to"
                            v-slot="{ isActive, navigate }"
                            custom
                        >
                            <span
                                class="flex cursor-pointer items-center gap-3 rounded-md px-3 py-2.5 hover:bg-zinc-200 dark:hover:bg-slate-700"
                                :class="
                                    isItemActive(isActive)
                                        ? 'text-yellow-700 dark:text-yellow-400'
                                        : 'text-zinc-600 dark:text-slate-100'
                                "
                                @click="
                                    navigate();
                                    close();
                                "
                            >
                                <component
                                    :is="
                                        isItemActive(isActive)
                                            ? item.selectedIcon
                                            : item.defaultIcon
                                    "
                                    class="h-5 w-5 flex-shrink-0"
                                    aria-hidden="true"
                                />
                                <span class="text-sm font-medium">{{ item.name }}</span>
                            </span>
                        </RouterLink>

                        <!-- Search -->
                        <span
                            class="flex cursor-pointer items-center gap-3 rounded-md px-3 py-2.5 hover:bg-zinc-200 dark:hover:bg-slate-700"
                            :class="
                                isSearchOpen
                                    ? 'text-yellow-700 dark:text-yellow-400'
                                    : 'text-zinc-600 dark:text-slate-100'
                            "
                            @click="
                                onSearchClick();
                                close();
                            "
                        >
                            <component
                                :is="
                                    isSearchOpen
                                        ? navigationItems[navigationItems.length - 1].selectedIcon
                                        : navigationItems[navigationItems.length - 1].defaultIcon
                                "
                                class="h-5 w-5 flex-shrink-0"
                                aria-hidden="true"
                            />
                            <span class="text-sm font-medium">{{ t("menu.search") }}</span>
                        </span>

                        <!-- My Activity -->
                        <RouterLink
                            :to="{ name: 'activity' }"
                            v-slot="{ isActive, navigate }"
                            custom
                        >
                            <span
                                class="flex cursor-pointer items-center gap-3 rounded-md px-3 py-2.5 hover:bg-zinc-200 dark:hover:bg-slate-700"
                                :class="
                                    isActive
                                        ? 'text-yellow-700 dark:text-yellow-400'
                                        : 'text-zinc-600 dark:text-slate-100'
                                "
                                @click="
                                    navigate();
                                    close();
                                "
                            >
                                <component
                                    :is="isActive ? FilledHeartIcon : HeartIcon"
                                    class="h-5 w-5 flex-shrink-0"
                                    aria-hidden="true"
                                />
                                <span class="text-sm font-medium">{{
                                    t("profile_menu.activity")
                                }}</span>
                            </span>
                        </RouterLink>

                        <div class="mt-2 border-t border-zinc-200 pt-3 dark:border-slate-700">
                            <!-- App update -->
                            <span
                                v-if="isUpdateAvailable"
                                class="flex cursor-pointer items-center gap-3 rounded-md px-3 py-2.5 text-yellow-700 hover:bg-zinc-200 dark:text-yellow-400 dark:hover:bg-slate-700"
                                data-test="menu-app-update"
                                @click="
                                    applyUpdate();
                                    close();
                                "
                            >
                                <ArrowDownTrayIcon
                                    class="h-5 w-5 flex-shrink-0"
                                    aria-hidden="true"
                                />
                                <span class="text-sm font-medium">{{
                                    t("profile_menu.update_available")
                                }}</span>
                            </span>

                            <!-- Theme -->
                            <span
                                class="flex cursor-pointer items-center gap-3 rounded-md px-3 py-2.5 text-zinc-600 hover:bg-zinc-200 dark:text-slate-100 dark:hover:bg-slate-700"
                                @click="
                                    showThemeSelector = true;
                                    close();
                                "
                            >
                                <SunIcon class="h-5 w-5 flex-shrink-0" aria-hidden="true" />
                                <span class="text-sm font-medium">{{
                                    t("profile_menu.theme")
                                }}</span>
                            </span>

                            <!-- Language -->
                            <span
                                class="flex cursor-pointer items-center gap-3 rounded-md px-3 py-2.5 text-zinc-600 hover:bg-zinc-200 dark:text-slate-100 dark:hover:bg-slate-700"
                                @click="
                                    showLanguageModal = true;
                                    close();
                                "
                            >
                                <LanguageIcon class="h-5 w-5 flex-shrink-0" aria-hidden="true" />
                                <div class="flex flex-col leading-none">
                                    <span class="text-sm font-medium">{{
                                        t("profile_menu.language")
                                    }}</span>
                                    <span
                                        v-if="appLanguageAsRef?.name"
                                        class="mt-0.5 text-xs text-zinc-500 dark:text-slate-300"
                                        >{{ appLanguageAsRef.name }}</span
                                    >
                                </div>
                            </span>

                            <!-- Settings -->
                            <RouterLink
                                :to="{ name: 'settings' }"
                                v-slot="{ isActive, navigate }"
                                custom
                            >
                                <span
                                    class="flex cursor-pointer items-center gap-3 rounded-md px-3 py-2.5 hover:bg-zinc-200 dark:hover:bg-slate-700"
                                    :class="
                                        isActive
                                            ? 'text-yellow-700 dark:text-yellow-400'
                                            : 'text-zinc-600 dark:text-slate-100'
                                    "
                                    @click="
                                        navigate();
                                        close();
                                    "
                                >
                                    <component
                                        :is="isActive ? FilledCog6ToothIcon : Cog6ToothIcon"
                                        class="h-5 w-5 flex-shrink-0"
                                        aria-hidden="true"
                                    />
                                    <span class="text-sm font-medium">{{
                                        t("profile_menu.settings")
                                    }}</span>
                                </span>
                            </RouterLink>
                        </div>
                    </div>
                </div>

                <!-- Footer -->
                <div class="border-t border-zinc-200 px-3 py-3 dark:border-slate-700">
                    <!-- Privacy Policy -->
                    <button
                        type="button"
                        class="mb-1 flex w-full cursor-pointer items-center gap-3 rounded-md px-3 py-2.5 text-left text-zinc-600 hover:bg-zinc-200 dark:text-slate-100 dark:hover:bg-slate-700"
                        @click="
                            showPrivacyPolicyModal = true;
                            close();
                        "
                    >
                        <ShieldCheckIcon class="h-5 w-5 flex-shrink-0" aria-hidden="true" />
                        <span class="text-sm font-medium">{{
                            t("profile_menu.privacy_policy")
                        }}</span>
                    </button>

                    <!-- Logout / Login -->
                    <button
                        type="button"
                        class="mb-2 flex w-full cursor-pointer items-center gap-3 rounded-md px-3 py-2.5 text-left text-zinc-600 hover:bg-zinc-200 dark:text-slate-100 dark:hover:bg-slate-700"
                        @click="
                            isAuthenticated ? handleLogout() : handleLogin();
                            close();
                        "
                    >
                        <component
                            :is="
                                isAuthenticated
                                    ? ArrowRightEndOnRectangleIcon
                                    : ArrowLeftEndOnRectangleIcon
                            "
                            class="h-5 w-5 flex-shrink-0"
                            aria-hidden="true"
                        />
                        <span class="text-sm font-medium">
                            {{
                                isAuthenticated ? t("profile_menu.logout") : t("profile_menu.login")
                            }}
                        </span>
                    </button>

                    <!-- Profile display -->
                    <div
                        v-if="isAuthenticated"
                        class="flex items-center gap-3 rounded-md px-3 py-1.5"
                    >
                        <img
                            v-if="user?.picture"
                            class="h-8 w-8 flex-shrink-0 rounded-full bg-slate-50"
                            :src="user.picture"
                            alt=""
                        />
                        <div
                            v-else
                            class="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-zinc-300 dark:bg-slate-600"
                        >
                            <UserIcon class="h-5 w-5 text-zinc-600 dark:text-slate-100" />
                        </div>
                        <span
                            class="flex-1 truncate text-sm font-medium text-zinc-700 dark:text-slate-100"
                        >
                            {{ user?.name || user?.email }}
                        </span>
                    </div>
                </div>
            </div>
        </div>
    </Teleport>

    <template v-if="isMounted && trigger !== 'bars'">
        <LanguageModal :isVisible="showLanguageModal" @close="showLanguageModal = false" />
        <ThemeSelectorModal :isVisible="showThemeSelector" @close="showThemeSelector = false" />

        <LDialog
            v-model:open="showLogoutDialog"
            :title="t('logout.modal.title')"
            :description="t('logout.modal.description')"
            :primaryAction="confirmLogout"
            :primaryButtonText="t('logout.modal.button_logout')"
            :secondaryAction="() => (showLogoutDialog = false)"
            :secondaryButtonText="t('logout.modal.button_cancel')"
        >
            <label
                class="mt-4 flex cursor-pointer items-start gap-3 rounded-lg bg-zinc-100/80 p-3 dark:bg-slate-800/40"
            >
                <LToggle
                    class="mt-0.5"
                    :modelValue="forceReauthOnNextLogin"
                    @update:modelValue="(value: boolean) => (forceReauthOnNextLogin = value)"
                    data-test="shared-device-toggle"
                />
                <span class="text-sm leading-snug">
                    <span class="block font-medium text-zinc-900 dark:text-white">
                        {{ t("logout.modal.force_global_logout_label") }}
                    </span>
                    <span class="mt-1 block text-xs text-zinc-500 dark:text-slate-300">
                        {{ t("logout.modal.force_global_logout_description") }}
                    </span>
                </span>
            </label>
        </LDialog>
    </template>
</template>
