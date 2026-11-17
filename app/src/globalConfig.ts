import {
    DocType,
    HybridQuery,
    isConnected,
    maxQueryLanguages,
    queryLocal,
    reportError,
    syncActive,
    type LanguageDto,
    type Uuid,
} from "luminary-shared";
import { computed, ref, watch, watchEffect, type WatchStopHandle } from "vue";
import { loadFallbackImageUrls } from "./util/loadFallbackImages";
import { migrateSeenToUserActivity, migrateUserActivityOnStartup } from "./userActivity/migrate";
import { startContentProgressMirror } from "./userActivity/fromContentProgress";
import { pruneUserActivityTombstones } from "./userActivity/store";
import { setBootStage } from "./bootDiagnostics";

export const appName = import.meta.env.VITE_APP_NAME;
export const apiUrl = import.meta.env.VITE_API_URL;
/** Interval between expired-document sweeps; shared falls back to 3 hours when unset/invalid. */
export const deleteExpiredIntervalMs =
    Number(import.meta.env.VITE_DELETE_EXPIRED_INTERVAL_MS) || undefined;
export const isDevMode = import.meta.env.DEV;
export const isTestEnviroment = import.meta.env.MODE === "test";
export const cmsUrl = ref(import.meta.env.VITE_CLIENT_CMS_URL);

const isTestEnv = import.meta.env.MODE === "test";

const windowWidth = ref(window.innerWidth);
window.addEventListener("resize", () => {
    windowWidth.value = window.innerWidth;
});
// Tailwind breakpoints: md = 768px, lg = 1024px
export const isMdScreen = computed(() => windowWidth.value < 768);
export const isMobileScreen = computed(() => windowWidth.value < 1024);
export const isSmallScreen = computed(() => windowWidth.value < 1500);

/**
 * We want to only show one privacy policy modal per session.
 * This is used to track one singular instance of the modal being shown.
 */
export const showPrivacyPolicyModal = ref(false);

/**
 * Whether the user has opted into reduced data usage (OS/browser "Data Saver"). Read from the
 * Network Information API's `saveData` flag, which Chromium-based browsers expose even when they
 * don't yet support the `prefers-reduced-data` media query. Returns false when unknown (Safari/iOS).
 */
export const isDataSaverEnabled = (): boolean => {
    if (isTestEnv) return false;

    return !!(
        (navigator as any).connection ||
        (navigator as any).mozConnection ||
        (navigator as any).webkitConnection
    )?.saveData;
};

/**
 * How much data to save: `light` keeps video but holds it to its lowest quality and lightens images;
 * `strict` also starts media with the sound only. Chosen on the Settings page.
 */
export type DataSaverLevel = "off" | "light" | "strict";

const DATA_SAVER_LEVEL_KEY = "dataSaverLevel";
const DATA_SAVER_LEVELS: readonly DataSaverLevel[] = ["off", "light", "strict"];

/** The level stored, else the on/off switch it replaced (on meant what `strict` does); null until chosen. */
function readDataSaverLevel(): DataSaverLevel | null {
    const stored = localStorage.getItem(DATA_SAVER_LEVEL_KEY) as DataSaverLevel | null;
    if (stored && DATA_SAVER_LEVELS.includes(stored)) return stored;
    const legacy = localStorage.getItem("dataSaver");
    if (legacy === "true") return "strict";
    if (legacy === "false") return "off";
    return null;
}

/** The level the user chose on the Settings page; null until they choose one. */
export const dataSaverLevel = ref<DataSaverLevel | null>(readDataSaverLevel());
watch(dataSaverLevel, (level) => {
    if (level === null) localStorage.removeItem(DATA_SAVER_LEVEL_KEY);
    else localStorage.setItem(DATA_SAVER_LEVEL_KEY, level);
    localStorage.removeItem("dataSaver");
});

/**
 * The level in force: the user's choice, else `light` while the device's own Data Saver is on. The
 * measured connection speed (`useNetworkSpeedEstimator`) lightens images on its own, apart from this.
 */
export const effectiveDataSaverLevel = computed<DataSaverLevel>(
    () => dataSaverLevel.value ?? (isDataSaverEnabled() ? "light" : "off"),
);

/** Any data saving is in force (light or strict). */
export const dataSaverOn = computed(() => effectiveDataSaverLevel.value !== "off");

/** The user chose to save data (light or strict); setting it picks `strict` or `off`. */
export const userDataSaverEnabled = computed<boolean>({
    get: () => dataSaverLevel.value === "light" || dataSaverLevel.value === "strict",
    set: (enabled) => (dataSaverLevel.value = enabled ? "strict" : "off"),
});

/**
 * Whether the next video plays by itself when one ends (a short countdown first). On unless the user turns it off,
 * on the Settings page or the now-playing screen. Persisted to localStorage.
 */
export const autoplayNext = ref(localStorage.getItem("autoplay") !== "false");
watch(autoplayNext, (on) => {
    localStorage.setItem("autoplay", String(on));
});

/**
 * Where the media player puts a video's subtitles: over the foot of the picture (true), or in a band under it
 * (false, the default). Persisted to localStorage and toggled from the Settings page.
 */
export const subtitlesOnVideo = ref(localStorage.getItem("subtitlesOnVideo") === "true");
watch(subtitlesOnVideo, (onVideo) => {
    localStorage.setItem("subtitlesOnVideo", String(onVideo));
});

/**
 * The subtitles the viewer last chose, carried to every video and audio opened after: `on` is whether they were left
 * on, `lang` the language picked. On until the viewer turns them off. Persisted to localStorage.
 */
export const subtitlePreference = ref<{ on: boolean; lang?: string }>(
    (() => {
        try {
            const stored = JSON.parse(localStorage.getItem("subtitlePreference") ?? "null");
            if (stored && typeof stored.on === "boolean") return stored;
        } catch {
            /* an unreadable value is no preference */
        }
        return { on: true };
    })(),
);
watch(subtitlePreference, (preference) => {
    localStorage.setItem("subtitlePreference", JSON.stringify(preference));
});

/**
 * Get device information.
 * @returns
 */
export const getDeviceInfo = () => {
    return {
        platform: (navigator as any).userAgentData?.platform || navigator.platform,
        userAgent: navigator.userAgent,
    };
};

/**
 * True when the user is on a macOS / iOS device.
 * Used to show platform-appropriate keyboard shortcut labels (e.g. Cmd+K vs Ctrl+K).
 */
export const isMac = computed(() => {
    if (typeof navigator === "undefined") return false;
    const uaDataPlatform = (navigator as any).userAgentData?.platform?.toLowerCase?.() ?? "";
    if (uaDataPlatform) return uaDataPlatform.includes("mac");

    const ua = (navigator.userAgent || "").toLowerCase();
    return (
        ua.includes("mac os") ||
        ua.includes("macintosh") ||
        ua.includes("iphone") ||
        ua.includes("ipad")
    );
});

/**
 * True when the app is running as an installed PWA (launched from the home-screen
 * icon in standalone mode), as opposed to a normal browser tab. Used to widen the
 * content sync window for installed users. Evaluated once at startup in main.ts.
 */
export const isInstalledStandalone = (): boolean => {
    if (typeof window === "undefined") return false;
    // iOS Safari home-screen apps (non-standard, predates display-mode support).
    if ((window.navigator as any).standalone === true) return true;
    if (typeof window.matchMedia !== "function") return false;
    return ["standalone", "minimal-ui", "fullscreen"].some(
        (mode) => window.matchMedia(`(display-mode: ${mode})`).matches,
    );
};

/**
 * The list of CMS defined languages as Vue ref.
 */
export const cmsLanguages = ref<LanguageDto[]>([]);

/**
 * The preferred language ID as Vue ref.
 */
export const appLanguageIdsAsRef = ref<string[]>(
    JSON.parse(localStorage.getItem("languages") || "[]") as string[],
);

/**
 * Whether language changes are written to local storage. The web build hydrates in the language the
 * edge picked for the URL, which is not a choice the visitor made, so it suspends persistence for
 * that seed (see `ssg/hydrationLanguage.ts`) until the language modal commits a real selection.
 */
let languagePersistenceSuspended = false;
export const suspendLanguagePersistence = () => (languagePersistenceSuspended = true);
export const resumeLanguagePersistence = () => (languagePersistenceSuspended = false);

// Save the preferred languages to local storage
// Note: We could have used useLocalStorage from VueUse, but it seems to be difficult
// to test as mocking localStorage is not working very well. For this reason
// we are using a watcher so that we can use the ref directly and test it easily
// without interactions with localStorage (which we choose to ignore for now in testing).
watch(
    appLanguageIdsAsRef,
    (newVal) => {
        if (languagePersistenceSuspended) return;
        localStorage.setItem("languages", JSON.stringify(newVal.filter((id) => id != null)));
    },
    { deep: true },
);

/** Preferred-language cap until the API has sent its query language cap (older APIs never do). */
export const DEFAULT_MAX_PREFERRED_LANGUAGES = 3;

/**
 * How many languages a user may prefer: the API's query language cap (`maxQueryLanguages`, sent in
 * `clientConfig`) minus one, because the display default (English) is auto-appended in
 * `appDisplayLanguageIdsAsRef` and also counts against the API's cap. Never under one, so a cap of
 * one still leaves the user a language rather than the default cap, which would exceed it.
 */
export const maxPreferredLanguages = computed(() =>
    maxQueryLanguages.value > 0
        ? Math.max(1, maxQueryLanguages.value - 1)
        : DEFAULT_MAX_PREFERRED_LANGUAGES,
);

/** Product cap on how many languages a user may sync (download for offline). */
export const MAX_SYNCED_LANGUAGES = 3;

/**
 * Normalize the preferred order: drop null/duplicate ids and cap to `maxPreferredLanguages`. Applied
 * on load (`initLanguage` + a module watcher, to normalize an over-cap persisted set) and on the
 * LanguageModal Save commit.
 */
export const normalizePreferredLanguages = (order: string[]): string[] =>
    [...new Set(order.filter((id) => id != null))].slice(0, maxPreferredLanguages.value);

/**
 * Normalize a synced-language set against the preferred order: drop ids that are no longer preferred
 * (or invalid), force-include the primary (the first preferred language) so at least one language is
 * always synced (guarantees ≥1), and cap to MAX_SYNCED_LANGUAGES. Applied at the points that can
 * break the invariant — the LanguageModal Save commit and `initLanguage`. (Since the preferred order
 * is itself capped, `synced ⊆ order` is already ≤ cap; the slice is a defensive backstop.)
 */
export const normalizeSyncedLanguages = (synced: string[], order: string[]): string[] => {
    const primary = order[0];
    let next = synced.filter((id) => id != null && order.includes(id));
    if (primary && !next.includes(primary)) next = [primary, ...next];
    return next.slice(0, MAX_SYNCED_LANGUAGES);
};

// Cap the preferred set to maxPreferredLanguages, again whenever the API lowers its cap. Self-
// normalizing: idempotent, so the change-guard stops it re-firing after one convergence tick.
// `immediate` also normalizes an over-cap persisted set on load (before content sync runs), so
// downstream reads never see more than the cap. Declared before the synced ref/watcher so the
// preferred set is capped before the synced set is normalized against it.
watch(
    [appLanguageIdsAsRef, maxPreferredLanguages],
    ([order]) => {
        const normalized = normalizePreferredLanguages(order);
        const changed =
            normalized.length !== order.length || normalized.some((id, i) => id !== order[i]);
        if (changed) appLanguageIdsAsRef.value = normalized;
    },
    { deep: true, immediate: true },
);

/**
 * The set of languages the user has chosen to **sync** (download for offline) — the "Available
 * offline" checkboxes. A subset of the preferred order that always includes the primary. Drives
 * sync (`sync.ts`), the shared keep gate + fallback `$nin` (via `config.appLanguageIdsAsRef`), and
 * eviction. Distinct from the preferred *display* order (`appLanguageIdsAsRef`): a user can prefer
 * many languages for display but download only a subset.
 */
/**
 * Bumped whenever the local cache is cleared (Settings → "clear local cache" / `db.purge`). Bound to
 * the `<KeepAlive :key>` in `App.vue` so the kept-alive overview pages (Home / Explore / Watch) are
 * discarded and re-created from the now-empty cache, rather than showing their pre-purge state.
 */
export const localCacheVersion = ref(0);

export const appSyncedLanguageIdsAsRef = ref<string[]>(
    JSON.parse(localStorage.getItem("syncedLanguages") || "[]") as string[],
);
watch(
    appSyncedLanguageIdsAsRef,
    (newVal) => {
        // Also gated: the synced set is derived from the preferred order by the watcher below, so an
        // unpersisted seed would otherwise still reach local storage through that cascade.
        if (languagePersistenceSuspended) return;
        localStorage.setItem("syncedLanguages", JSON.stringify(newVal.filter((id) => id != null)));
    },
    { deep: true },
);

// Keep the synced set seeded + normalized against the preferred order at ALL times — at module load
// (deriving from the persisted preferred languages) and whenever the preferred order changes — not
// only inside `initLanguage`. Without this, a startup timing gap could leave the synced set empty,
// which would skip content sync entirely AND break the `persistOffline` gate (no content `syncList`
// entry → `isSyncableDoc` rejects every fetched doc → nothing is written to `db.docs`).
watch(
    appLanguageIdsAsRef,
    (order) => {
        const normalized = normalizeSyncedLanguages(appSyncedLanguageIdsAsRef.value, order);
        const cur = appSyncedLanguageIdsAsRef.value;
        const changed =
            normalized.length !== cur.length || normalized.some((id, i) => id !== cur[i]);
        if (changed) appSyncedLanguageIdsAsRef.value = normalized;
    },
    { deep: true, immediate: true },
);

/**
 * Locally searchable languages in display priority order: the primary preferred
 * language first, followed only by other preferred languages the user downloaded.
 * Unlike `appDisplayLanguageIdsAsRef`, this deliberately excludes the fetched
 * default-language fallback because local FTS has no complete local corpus for it.
 */
export const appSyncedDisplayLanguageIdsAsRef = computed<string[]>(() => {
    const synced = new Set(appSyncedLanguageIdsAsRef.value);
    return appLanguageIdsAsRef.value.filter((id) => synced.has(id));
});

/**
 * The list of user selected languages sorted by preference as Vue ref.
 */
export const appLanguagesPreferredAsRef = computed(
    () =>
        appLanguageIdsAsRef.value
            .map((id) =>
                cmsLanguages.value ? cmsLanguages.value.find((l) => l._id === id) : undefined,
            )
            .filter((l) => l) as LanguageDto[],
);

/**
 * The preferred language's ID as Vue ref.
 */
export const appLanguagePreferredIdAsRef = computed(() =>
    appLanguageAsRef.value ? appLanguageAsRef.value._id : undefined,
);

/**
 * The default language document as Vue ref.
 */
export const cmsDefaultLanguage = computed(() => cmsLanguages.value.find((l) => l.default === 1));

/**
 * The user's selected (synced) languages PLUS the CMS default appended as the final display
 * fallback (when not already selected). This drives the display-side language-priority selection
 * (`mangoIsPublished`) so a post with no selected translation still resolves deterministically to
 * the default and renders as a single tile — WITHOUT the default being synced. The synced set
 * (`appLanguageIdsAsRef`) intentionally excludes the default; content the user lacks a selected
 * translation for is fetched on demand and kept by the live language-priority gate.
 */
export const appDisplayLanguageIdsAsRef = computed<string[]>(() => {
    const defaultId = cmsDefaultLanguage.value?._id;
    if (defaultId && !appLanguageIdsAsRef.value.includes(defaultId)) {
        return [...appLanguageIdsAsRef.value, defaultId];
    }
    return appLanguageIdsAsRef.value;
});

/**
 * The preferred language document as Vue ref.
 * This is automatically updated when appLanguagesPreferredAsRef changes.
 */
export const appLanguageAsRef = computed(() => appLanguagesPreferredAsRef.value[0]);

/**
 * Initialize the language settings. If no user preferred language is set, the browser preferred language is used if it is supported. Otherwise, the CMS default language is used.
 */
export const initLanguage = () => {
    return new Promise<void>((resolve) => {
        // Language is a fully-synced type, so this HybridQuery reads from IndexedDB
        // only. Constructed at app scope (never disposed) — its output ref feeds the
        // shared cmsLanguages list.
        const languagesQuery = new HybridQuery<LanguageDto>(
            { selector: { type: DocType.Language } },
            // The re-route when sync registers the Language type is the same list, so keep
            // it: everything downstream resolves against these languages.
            { live: true, keepPreviousResult: true },
        );

        // Watch for CMS languages and update cmsLanguages
        watch(
            languagesQuery.output,
            (newVal) => {
                // Clear and update cmsLanguages
                cmsLanguages.value.length = 0;
                cmsLanguages.value.push(...newVal);
            },
            { deep: true },
        );

        // Seed straight from IndexedDB. The query above only reads Dexie once sync has
        // registered the Language type; without a registration it waits on the API, so an
        // offline start would never leave the splash screen even with languages on the
        // device. Skipped once the query has produced its own (authoritative) list.
        const localSeedSettled = ref(false);
        queryLocal<LanguageDto>({ selector: { type: DocType.Language } })
            .then((languages) => {
                if (cmsLanguages.value.length || !languages.length) return;
                cmsLanguages.value.push(...languages);
            })
            .catch((err) => reportError(err, { area: "language", op: "local-read" }))
            .finally(() => (localSeedSettled.value = true));

        // Torn down from whichever path resolves first: leaving it subscribed would keep this
        // call's HybridQuery and watchers reactive for the lifetime of the page.
        // Held on an object so the effect below can tear itself down without referencing a
        // binding that does not exist yet on its first, synchronous pass.
        const bootGate: { stop?: WatchStopHandle; stopped: boolean } = { stopped: false };
        const stopGate = () => {
            bootGate.stopped = true;
            bootGate.stop?.();
        };

        // Wait for cmsLanguages to populate before resolving so the i18n watcher
        // has loaded translations by the time the splash screen ends.
        const unwatchCmsLanguages = watch(
            cmsLanguages,
            (_languages) => {
                if (!_languages || _languages.length === 0) return;

                // Filter out invalid language IDs and cap to the preferred-language limit.
                appLanguageIdsAsRef.value = normalizePreferredLanguages(
                    appLanguageIdsAsRef.value.filter((id) =>
                        _languages.some((lang) => lang._id === id),
                    ),
                );

                // If user still has no preferred languages, set browser preferred or CMS default
                if (appLanguageIdsAsRef.value.length === 0) {
                    // Try browser preferred language first
                    const browserPreferredLanguageId = _languages.find((l) =>
                        navigator.languages.includes(l.languageCode),
                    )?._id;

                    if (browserPreferredLanguageId) {
                        appLanguageIdsAsRef.value = [browserPreferredLanguageId];
                    } else {
                        // Fall back to CMS default language
                        const cmsDefaultLang = _languages.find((l) => l.default === 1);
                        if (cmsDefaultLang) {
                            appLanguageIdsAsRef.value = [cmsDefaultLang._id];
                        }
                    }
                }
                // NB: the CMS default language is intentionally NOT force-added to the preferred
                // (display) order. A post with no translation in the user's selected languages is
                // shown via on-demand fetch + the live language-priority keep gate, and the default
                // remains the display fallback through `appDisplayLanguageIdsAsRef` — so it no
                // longer needs to be synced to every device.

                // Normalize the synced set against the (now-validated) preferred order: drop invalid
                // ids and force-include the primary, so at least one language is always synced.
                appSyncedLanguageIdsAsRef.value = normalizeSyncedLanguages(
                    appSyncedLanguageIdsAsRef.value,
                    appLanguageIdsAsRef.value,
                );

                unwatchCmsLanguages();
                stopGate();
                resolve();
            },
            { deep: true },
        );

        // Languages arrive only through sync, so a client that starts offline with an empty
        // database has nothing to wait for. Rather than giving the wait a deadline, boot on
        // the conditions that mean none are coming: no connection to deliver them, or a sync
        // pass that has run to completion and left the local set empty. The watcher above is
        // deliberately left live either way, so a later sync still normalizes the
        // preferred/synced sets.
        let sawSyncRun = false;
        bootGate.stop = watchEffect(() => {
            if (bootGate.stopped) return bootGate.stop?.();
            setBootStage(
                `Loading languages (available: ${cmsLanguages.value.length}; local read: ${localSeedSettled.value ? "done" : "pending"}; query: ${languagesQuery.isFetching.value ? "pending" : "done"}; connected: ${isConnected.value}; sync: ${syncActive.value})`,
            );
            if (syncActive.value) sawSyncRun = true;

            // Still a chance of languages: a read is in flight, or some arrived. The seed
            // above is awaited too — without it this concludes "none are coming" while the
            // languages already on the device are still being read.
            if (languagesQuery.isFetching.value) return;
            if (!localSeedSettled.value) return;
            if (cmsLanguages.value.length > 0) return;

            const syncPassFinished = sawSyncRun && !syncActive.value;
            if (isConnected.value && !syncPassFinished) return;

            stopGate();
            resolve();
        });
        // `stopGate()` above runs before this assignment when the effect settles on its first,
        // synchronous pass, so the handle it needed did not exist yet.
        if (bootGate.stopped) bootGate.stop();
    });
};

type Like = {
    id: Uuid;
    ts: number;
};

export type UserPreferences = {
    likes?: Array<Like>;
    privacyPolicy?: { status: "accepted" | "necessaryOnly"; ts: number };
};

/** Installs predating the rename hold the same entries under `bookmarks`. */
function readUserPreferences(): UserPreferences {
    const { bookmarks: legacyBookmarks, ...stored } = JSON.parse(
        localStorage.getItem("userPreferences") || "{}",
    );
    return legacyBookmarks && !stored.likes ? { ...stored, likes: legacyBookmarks } : stored;
}

/**
 * The user preferences as Vue ref.
 */
export const userPreferencesAsRef = ref(readUserPreferences());
watch(userPreferencesAsRef.value, (newVal) => {
    localStorage.setItem("userPreferences", JSON.stringify({ ...newVal }));
});

/**
 * Starts activity maintenance and progress mirroring after the source migration.
 */
let userActivityStarted = false;
export const initUserActivity = () => {
    if (userActivityStarted) return;
    userActivityStarted = true;
    // Expired tombstones are dropped once per start.
    void pruneUserActivityTombstones().catch((err) =>
        console.error("User activity tombstone prune failed:", err),
    );

    // Reading history is taken from the continue-reading store, so the mirror has to be
    // listening before anything can scroll.
    startContentProgressMirror();

    void migrateSeenToUserActivity().catch((err) =>
        console.error("Seen ids migration failed:", err),
    );

    // The source opens before auth connects the socket; retry unresolved legacy content online.
    watch(
        isConnected,
        (connected) => {
            if (connected)
                void migrateUserActivityOnStartup().catch((error) =>
                    console.error("User activity migration retry failed:", error),
                );
        },
        { immediate: true },
    );
};

/**
 * Query string parameters captured on app startup
 */
export const queryParams = new URLSearchParams(window.location.search);

const _theme = ref(localStorage.getItem("theme") || "system");

/**
 * The selected theme as Vue ref.
 */
export const theme = computed<"system" | "dark" | "light">({
    get: () => {
        if (_theme.value != "dark" && _theme.value != "light") return "system";
        return _theme.value;
    },
    set: (value) => {
        _theme.value = value;
        localStorage.setItem("theme", value);
    },
});

/**
 * Returns true if the theme is dark, false if it is light. When the theme is set to "System", it returns true if the system's preferred color scheme is dark.
 */
export const isDarkTheme = ref(document.documentElement.classList.contains("dark"));

// Live-syncs with OS `prefers-color-scheme` while theme === "system". The matchMedia check inside the watcher alone only runs on in-app theme changes — without this listener, a user flipping OS dark mode mid-session wouldn't update the app.
const systemThemeQuery = window.matchMedia("(prefers-color-scheme: dark)");

const applySystemTheme = () => {
    if (systemThemeQuery.matches) {
        document.documentElement.classList.add("dark");
    } else {
        document.documentElement.classList.remove("dark");
    }
    isDarkTheme.value = document.documentElement.classList.contains("dark");
};

// Watch the theme and apply to the document's CSS classes
watch(
    theme,
    (t) => {
        // Remove any existing system theme listener before re-evaluating
        systemThemeQuery.removeEventListener("change", applySystemTheme);

        if (t === "system") {
            applySystemTheme();
            // Keep dark class in sync when the OS theme changes
            systemThemeQuery.addEventListener("change", applySystemTheme);
        } else if (t === "dark") {
            document.documentElement.classList.add("dark");
            isDarkTheme.value = true;
        } else {
            document.documentElement.classList.remove("dark");
            isDarkTheme.value = false;
        }
    },
    { immediate: true },
);

export const fallbackImageUrls = loadFallbackImageUrls();

/**
 * True while the app's Startup function is still running. Used to display the loading splash screen.
 */
export const isAppLoading = ref(!new URLSearchParams(window.location.search).has("nosplash"));

/**
 * The viewer has allowed videos hosted by YouTube to load without asking each time, on this device.
 * Off until they tick "Always allow" on a notice; the Settings page turns it off again. A
 * module-level singleton like Data Saver, so the notice and the Settings toggle share one value.
 */
export const youtubeAlwaysAllow = ref(localStorage.getItem("youtubeAlwaysAllow") === "true");
watch(youtubeAlwaysAllow, (allowed) => {
    localStorage.setItem("youtubeAlwaysAllow", String(allowed));
});

/**
 * The chapters and up next panel under a content page's player is put away: for someone who came to
 * read, and wants the text to start under the player. Remembered, like the other per-viewer settings,
 * in the browser. Open until the viewer folds it.
 */
export const chaptersPanelFolded = ref(localStorage.getItem("chaptersPanelFolded") === "true");
watch(chaptersPanelFolded, (folded) => {
    localStorage.setItem("chaptersPanelFolded", String(folded));
});
