import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, type App } from "vue";
import { createRouter, createWebHistory, type Router } from "vue-router";
import { DocType, isConnected, type AuthProviderDto } from "luminary-shared";
import * as Sentry from "@sentry/vue";
import { AuthFlowKey } from "@/build-time/contracts/auth-flow/token";

const {
    mockUserManager,
    mockWebStorageStateStore,
    mockGetUser,
    mockSigninSilent,
    mockSigninRedirect,
    mockSigninRedirectCallback,
    mockSignoutRedirect,
    mockClearStaleState,
    mockAddUserLoaded,
    mockAddUserUnloaded,
} = vi.hoisted(() => ({
    mockUserManager: vi.fn(),
    mockWebStorageStateStore: vi.fn(),
    mockGetUser: vi.fn(),
    mockSigninSilent: vi.fn(),
    mockSigninRedirect: vi.fn(),
    mockSigninRedirectCallback: vi.fn(),
    mockSignoutRedirect: vi.fn(),
    mockClearStaleState: vi.fn(),
    mockAddUserLoaded: vi.fn(),
    mockAddUserUnloaded: vi.fn(),
}));

// The token and the provider id it belongs to are only observable where they
// leave the module, so the shared socket is stubbed rather than connected.
const { mockSetAuth, mockReconnect, mockConnect, mockSetCustomHeader, mockRemoveCustomHeader } =
    vi.hoisted(() => ({
        mockSetAuth: vi.fn(),
        mockReconnect: vi.fn(),
        mockConnect: vi.fn(),
        mockSetCustomHeader: vi.fn(),
        mockRemoveCustomHeader: vi.fn(),
    }));

vi.mock("luminary-shared", async (importOriginal) => {
    const actual = await importOriginal<typeof import("luminary-shared")>();
    const socketStub = {
        setAuth: mockSetAuth,
        reconnect: mockReconnect,
        connect: mockConnect,
        disconnect: vi.fn(),
        on: vi.fn(),
        off: vi.fn(),
        emit: vi.fn(),
    };
    // Proxy rather than a spread so the module's live bindings are preserved.
    return new Proxy(actual, {
        get(target, prop) {
            if (prop === "getSocket") return () => socketStub;
            if (prop === "setCustomHeader") return mockSetCustomHeader;
            if (prop === "removeCustomHeader") return mockRemoveCustomHeader;
            return Reflect.get(target, prop);
        },
    });
});

const { mockFlushActivity, mockClearActivity, mockSuspendActivity, mockNotify } = vi.hoisted(
    () => ({
        mockFlushActivity: vi.fn(),
        mockClearActivity: vi.fn(),
        mockSuspendActivity: vi.fn(),
        mockNotify: vi.fn(),
    }),
);
vi.mock("@/userActivity/source", () => ({
    flushUserActivity: mockFlushActivity,
    clearLocalUserActivity: mockClearActivity,
    suspendUserActivitySync: mockSuspendActivity,
}));
vi.mock("@/stores/notification", () => ({
    useNotificationStore: () => ({ addNotification: mockNotify }),
}));

vi.mock("oidc-client-ts", () => ({
    UserManager: mockUserManager,
    WebStorageStateStore: mockWebStorageStateStore,
}));

vi.mock("@sentry/vue", () => ({
    captureException: vi.fn(),
}));

import {
    ACTIVE_PROVIDER_KEY,
    activeProviderId,
    clearAuthCache,
    closeProviderModal,
    currentReturnTo,
    ensureFreshToken,
    hasPersistedSession,
    isAuthenticated,
    isAuthPluginInstalled,
    loginWithProvider,
    openProviderModal,
    PENDING_PROVIDER_KEY,
    persistActiveProvider,
    providerModalReturnTo,
    readPersistedProvider,
    refreshTokenSilently,
    refreshTokenWithOutcome,
    resolveActiveProvider,
    sanitizeReturnTo,
    setupAuth,
    showProviderSelectionModal,
    useAuth,
    user,
} from "./auth";
import {
    LEGACY_AUTH0_CACHE_PREFIX,
    ACTIVE_PROVIDER_KEY as STORAGE_ACTIVE_PROVIDER_KEY,
} from "./authStorage";

const providerA: AuthProviderDto = {
    _id: "provider-a",
    type: DocType.AuthProvider,
    updatedTimeUtc: 1704114000000,
    memberOf: [],
    label: "Acme",
    domain: "acme.auth0.com",
    clientId: "client-a",
    audience: "https://api.acme.com",
};

const providerB: AuthProviderDto = {
    _id: "provider-b",
    type: DocType.AuthProvider,
    updatedTimeUtc: 1704114000000,
    memberOf: [],
    label: "Beta",
    domain: "https://beta.example.com/",
    clientId: "client-b",
    audience: "https://api.beta.com",
};

function installManagerMock(): void {
    mockUserManager.mockImplementation(() => ({
        events: {
            addUserLoaded: mockAddUserLoaded,
            addUserUnloaded: mockAddUserUnloaded,
        },
        getUser: mockGetUser,
        signinSilent: mockSigninSilent,
        signinRedirect: mockSigninRedirect,
        signinRedirectCallback: mockSigninRedirectCallback,
        signoutRedirect: mockSignoutRedirect,
        clearStaleState: mockClearStaleState,
    }));
}

function resetWorld(): void {
    isConnected.value = true;
    mockFlushActivity.mockReset().mockResolvedValue(true);
    mockClearActivity.mockReset().mockResolvedValue(undefined);
    mockSuspendActivity.mockReset();
    mockNotify.mockReset();
    localStorage.clear();
    sessionStorage.clear();
    history.replaceState(null, "", "/");
    clearAuthCache();
    showProviderSelectionModal.value = false;
    providerModalReturnTo.value = undefined;

    for (const mock of [
        mockUserManager,
        mockWebStorageStateStore,
        mockGetUser,
        mockSigninSilent,
        mockSigninRedirect,
        mockSigninRedirectCallback,
        mockSignoutRedirect,
        mockClearStaleState,
        mockAddUserLoaded,
        mockAddUserUnloaded,
        mockSetAuth,
        mockReconnect,
        mockConnect,
        mockSetCustomHeader,
        mockRemoveCustomHeader,
        vi.mocked(Sentry.captureException),
    ])
        mock.mockReset();
    installManagerMock();
}

describe("auth", () => {
    beforeEach(resetWorld);
    afterEach(resetWorld);

    describe("resolveActiveProvider", () => {
        it("returns null when no OIDC provider configuration is persisted", async () => {
            expect(await resolveActiveProvider()).toBeNull();
        });

        it("restores the complete persisted provider without depending on an IdP cache key", async () => {
            persistActiveProvider(providerA);

            expect(await resolveActiveProvider()).toEqual({
                _id: providerA._id,
                domain: providerA.domain,
                clientId: providerA.clientId,
                audience: providerA.audience,
            });
        });

        it("does not infer a provider from legacy Auth0 cache keys", async () => {
            localStorage.setItem(
                `@@auth0spajs@@::${providerA.clientId}::${providerA.audience}::openid profile`,
                "{}",
            );
            sessionStorage.setItem(`a0.spajs.txs.${providerA.clientId}`, "{}");

            expect(await resolveActiveProvider()).toBeNull();
        });

        it("clears an incomplete pre-OIDC provider record", async () => {
            localStorage.setItem(
                ACTIVE_PROVIDER_KEY,
                JSON.stringify({ _id: providerA._id, domain: providerA.domain }),
            );
            localStorage.setItem("oidc.user:https://issuer:client-a", "old-user");
            sessionStorage.setItem("oidc.pending", "old-state");

            expect(await resolveActiveProvider()).toBeNull();
            expect(localStorage.getItem(ACTIVE_PROVIDER_KEY)).toBeNull();
            expect(localStorage.getItem("oidc.user:https://issuer:client-a")).toBeNull();
            expect(sessionStorage.getItem("oidc.pending")).toBeNull();
        });

        it("resolves to null without touching storage where localStorage does not exist", async () => {
            // auth.ts is importable from the Node prerender, which has no storage.
            vi.stubGlobal("localStorage", undefined);
            try {
                await expect(resolveActiveProvider()).resolves.toBeNull();
            } finally {
                vi.unstubAllGlobals();
            }
        });

        it("returns null for corrupt persisted JSON", async () => {
            localStorage.setItem(ACTIVE_PROVIDER_KEY, "{not valid json");

            expect(await resolveActiveProvider()).toBeNull();
            expect(localStorage.getItem(ACTIVE_PROVIDER_KEY)).toBeNull();
        });
    });

    describe("persistActiveProvider / readPersistedProvider", () => {
        it("round-trips complete non-secret OIDC client configuration", () => {
            persistActiveProvider(providerA);

            expect(readPersistedProvider()).toEqual({
                _id: providerA._id,
                domain: providerA.domain,
                clientId: providerA.clientId,
                audience: providerA.audience,
            });
            expect(localStorage.getItem(ACTIVE_PROVIDER_KEY)).not.toContain("access_token");
        });

        it("survives a storage write that throws, since a redirect must still proceed", () => {
            const setItem = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
                throw new Error("QuotaExceededError");
            });
            try {
                expect(() => persistActiveProvider(providerA)).not.toThrow();
                expect(setItem).toHaveBeenCalled();
                expect(readPersistedProvider()).toBeNull();
            } finally {
                setItem.mockRestore();
            }
        });

        it("writes nothing where localStorage does not exist", () => {
            vi.stubGlobal("localStorage", undefined);
            try {
                expect(() => persistActiveProvider(providerA)).not.toThrow();
                expect(readPersistedProvider()).toBeNull();
            } finally {
                vi.unstubAllGlobals();
            }
        });

        it("returns null when a required client setting is missing", () => {
            localStorage.setItem(
                ACTIVE_PROVIDER_KEY,
                JSON.stringify({ _id: "x", domain: "issuer", clientId: "c" }),
            );

            expect(readPersistedProvider()).toBeNull();
        });
    });

    describe("loginWithProvider", () => {
        it("records the sign-in as pending and starts a PKCE redirect with a generic OIDC manager", async () => {
            mockClearStaleState.mockResolvedValue(undefined);
            mockSigninRedirect.mockResolvedValue(undefined);

            await loginWithProvider(providerB, { prompt: "login" });

            // Only a completed callback makes it the active provider.
            expect(readPersistedProvider()).toBeNull();
            expect(JSON.parse(localStorage.getItem(PENDING_PROVIDER_KEY)!)._id).toBe(providerB._id);
            expect(activeProviderId.value).toBe(providerB._id);
            expect(isAuthPluginInstalled.value).toBe(true);
            expect(mockUserManager).toHaveBeenCalledWith(
                expect.objectContaining({
                    authority: "https://beta.example.com",
                    client_id: providerB.clientId,
                    response_type: "code",
                    scope: "openid profile email offline_access",
                    extraQueryParams: { audience: providerB.audience },
                }),
            );
            expect(mockWebStorageStateStore).toHaveBeenCalledWith({ store: window.localStorage });
            expect(mockClearStaleState).toHaveBeenCalledTimes(1);
            expect(mockSigninRedirect).toHaveBeenCalledWith({ prompt: "login" });
            expect(mockAddUserLoaded).toHaveBeenCalledTimes(1);
            expect(mockAddUserUnloaded).toHaveBeenCalledTimes(1);
        });

        it("omits the audience parameter for a provider that does not set one", async () => {
            mockClearStaleState.mockResolvedValue(undefined);
            mockSigninRedirect.mockResolvedValue(undefined);

            // A strict OIDC provider can reject `audience=` outright.
            await loginWithProvider({ ...providerA, audience: "" });

            expect(mockUserManager).toHaveBeenLastCalledWith(
                expect.objectContaining({ extraQueryParams: undefined }),
            );
        });

        it("does not add an empty prompt parameter", async () => {
            mockClearStaleState.mockResolvedValue(undefined);
            mockSigninRedirect.mockResolvedValue(undefined);

            await loginWithProvider(providerA);

            expect(mockSigninRedirect).toHaveBeenCalledWith({});
        });

        it("carries the current page through the redirect as local state", async () => {
            mockClearStaleState.mockResolvedValue(undefined);
            mockSigninRedirect.mockResolvedValue(undefined);
            history.replaceState(null, "", "/eng/restricted-article?x=1#top");

            await loginWithProvider(providerA);

            expect(mockSigninRedirect).toHaveBeenCalledWith({
                state: { returnTo: "/eng/restricted-article?x=1#top" },
            });
        });

        it("prefers an explicitly supplied destination over the current page", async () => {
            mockClearStaleState.mockResolvedValue(undefined);
            mockSigninRedirect.mockResolvedValue(undefined);
            history.replaceState(null, "", "/eng/some-other-page");

            await loginWithProvider(providerA, { returnTo: "/eng/restricted-article" });

            expect(mockSigninRedirect).toHaveBeenCalledWith({
                state: { returnTo: "/eng/restricted-article" },
            });
        });

        it("keeps the prompt alongside the destination", async () => {
            mockClearStaleState.mockResolvedValue(undefined);
            mockSigninRedirect.mockResolvedValue(undefined);
            history.replaceState(null, "", "/eng/restricted-article");

            await loginWithProvider(providerA, { prompt: "login" });

            expect(mockSigninRedirect).toHaveBeenCalledWith({
                prompt: "login",
                state: { returnTo: "/eng/restricted-article" },
            });
        });
    });

    describe("currentReturnTo / sanitizeReturnTo", () => {
        it("captures the path, query and hash of the current page", () => {
            history.replaceState(null, "", "/eng/post-slug?autoplay=true#chapter-2");

            expect(currentReturnTo()).toBe("/eng/post-slug?autoplay=true#chapter-2");
        });

        it("treats the home page as no destination", () => {
            history.replaceState(null, "", "/");

            expect(currentReturnTo()).toBeUndefined();
        });

        it("drops a spent authorization code when login is restarted from a callback URL", () => {
            history.replaceState(null, "", "/eng/post-slug?code=abc&state=xyz&autoplay=true");

            expect(currentReturnTo()).toBe("/eng/post-slug?autoplay=true");
        });

        it("rejects destinations that would navigate off-site", () => {
            expect(sanitizeReturnTo("//evil.example.com/phish")).toBeUndefined();
            expect(sanitizeReturnTo("/\\evil.example.com/phish")).toBeUndefined();
            expect(sanitizeReturnTo("https://evil.example.com")).toBeUndefined();
            expect(sanitizeReturnTo("eng/post-slug")).toBeUndefined();
            expect(sanitizeReturnTo(undefined)).toBeUndefined();
            expect(sanitizeReturnTo({ returnTo: "/eng/post-slug" })).toBeUndefined();
            expect(sanitizeReturnTo("/eng/post-slug")).toBe("/eng/post-slug");
        });
    });

    // hasPersistedSession backs useContentQuery's response-cache auth scoping
    // (fix for "flash of public content" on reload while logged in) — it must
    // stay a pure, synchronous localStorage peek, no Dexie/async work.
    describe("hasPersistedSession", () => {
        it("returns false on empty storage", () => {
            expect(hasPersistedSession()).toBe(false);
        });

        it("returns true from a persisted OIDC user cache key alone", () => {
            localStorage.setItem("oidc.user:https://issuer:client-a", "old-user");
            expect(hasPersistedSession()).toBe(true);
        });

        it("returns true from a legacy Auth0 session cache key alone", () => {
            localStorage.setItem(
                `@@auth0spajs@@::${providerA.clientId}::${providerA.audience}::openid profile email offline_access`,
                JSON.stringify({ body: {} }),
            );
            expect(hasPersistedSession()).toBe(true);
        });

        it("uses the shared storage constants", () => {
            expect(STORAGE_ACTIVE_PROVIDER_KEY).toBe(ACTIVE_PROVIDER_KEY);
            localStorage.setItem(
                `${LEGACY_AUTH0_CACHE_PREFIX}${providerA.clientId}::${providerA.audience}::openid profile email offline_access`,
                JSON.stringify({ body: {} }),
            );
            expect(hasPersistedSession()).toBe(true);
        });

        it("returns true from the persisted-provider fallback alone (issue #1671 eviction case)", () => {
            persistActiveProvider(providerA);
            expect(hasPersistedSession()).toBe(true);
        });

        it("returns false after clearAuthCache wipes all signals", () => {
            localStorage.setItem("oidc.user:https://issuer:client-a", "old-user");
            localStorage.setItem(
                `@@auth0spajs@@::${providerA.clientId}::${providerA.audience}::openid profile email offline_access`,
                JSON.stringify({ body: {} }),
            );
            persistActiveProvider(providerA);
            clearAuthCache();
            expect(hasPersistedSession()).toBe(false);
        });
    });

    describe("openProviderModal", () => {
        it("flips showProviderSelectionModal to true", () => {
            expect(showProviderSelectionModal.value).toBe(false);
            openProviderModal();
            expect(showProviderSelectionModal.value).toBe(true);
        });

        it("keeps the destination the caller captured at click time", () => {
            history.replaceState(null, "", "/eng/privacy-policy");

            openProviderModal("/eng/restricted-article");

            expect(providerModalReturnTo.value).toBe("/eng/restricted-article");
        });

        it("falls back to the current page when the caller passes no destination", () => {
            history.replaceState(null, "", "/eng/restricted-article");

            openProviderModal();

            expect(providerModalReturnTo.value).toBe("/eng/restricted-article");
        });

        it("drops the destination when the modal is closed without a pick", () => {
            openProviderModal("/eng/restricted-article");

            closeProviderModal();

            expect(showProviderSelectionModal.value).toBe(false);
            expect(providerModalReturnTo.value).toBeUndefined();
        });
    });

    describe("refreshTokenSilently", () => {
        const user = { access_token: "cached-token", expired: false, profile: { sub: "user-1" } };

        beforeEach(async () => {
            mockClearStaleState.mockResolvedValue(undefined);
            mockSigninRedirect.mockResolvedValue(undefined);
            await loginWithProvider(providerA);
            mockGetUser.mockReset();
            mockSigninSilent.mockReset();
        });

        describe("failure classification", () => {
            // Everything below turns on this: only an OAuth error body means the
            // credentials are dead. Anything else and the refresh token is very
            // likely still good, so the session must survive.
            it("reports a refused grant as rejected", async () => {
                const refusal = Object.assign(new Error("invalid_grant"), {
                    name: "ErrorResponse",
                    error: "invalid_grant",
                });
                mockGetUser.mockResolvedValue(null);
                mockSigninSilent.mockRejectedValue(refusal);

                await expect(refreshTokenWithOutcome({ ignoreCache: true })).resolves.toBe(
                    "rejected",
                );
            });

            it("reports an unreachable provider as unavailable, not a refusal", async () => {
                mockGetUser.mockResolvedValue(null);
                mockSigninSilent.mockRejectedValue(new TypeError("Failed to fetch"));

                await expect(refreshTokenWithOutcome({ ignoreCache: true })).resolves.toBe(
                    "unavailable",
                );
            });

            it("reports a 5xx from the token endpoint as unavailable", async () => {
                // oidc-client-ts only builds an ErrorResponse when the body carries
                // an OAuth `error`; a plain 5xx surfaces as a generic Error.
                mockGetUser.mockResolvedValue(null);
                mockSigninSilent.mockRejectedValue(new Error("Internal Server Error (500)"));

                await expect(refreshTokenWithOutcome({ ignoreCache: true })).resolves.toBe(
                    "unavailable",
                );
            });

            it("reports a request that never settles as unavailable", async () => {
                vi.useFakeTimers();
                try {
                    mockGetUser.mockResolvedValue(null);
                    mockSigninSilent.mockReturnValue(new Promise(() => {}));

                    const pending = refreshTokenWithOutcome({ ignoreCache: true });
                    await vi.advanceTimersByTimeAsync(30_000);

                    await expect(pending).resolves.toBe("unavailable");
                } finally {
                    vi.useRealTimers();
                }
            });

            it("reports an opaque access token as rejected", async () => {
                mockGetUser.mockResolvedValue(null);
                mockSigninSilent.mockResolvedValue({ access_token: "opaque", expired: false });

                await expect(
                    refreshTokenWithOutcome({ ignoreCache: true, requireJwt: true }),
                ).resolves.toBe("rejected");
            });
        });

        it("gives up on a token request that never settles, so the next caller isn't stuck", async () => {
            vi.useFakeTimers();
            try {
                mockSigninSilent.mockReturnValue(new Promise(() => {}));

                const hung = refreshTokenSilently({ ignoreCache: true });
                await vi.advanceTimersByTimeAsync(30_000);

                await expect(hung).resolves.toBe(false);

                // The single-flight slot is free again: a hung request must not
                // leave auth unrecoverable for every later caller.
                mockSigninSilent.mockResolvedValue(user);
                await expect(refreshTokenSilently({ ignoreCache: true })).resolves.toBe(true);
                expect(mockSigninSilent).toHaveBeenCalledTimes(2);
            } finally {
                vi.useRealTimers();
            }
        });

        describe("ensureFreshToken", () => {
            it("leaves a token with time left alone", async () => {
                mockGetUser.mockResolvedValue({ ...user, expires_in: 3600 });
                await refreshTokenSilently();
                mockSigninSilent.mockReset();

                await ensureFreshToken();
                expect(mockSigninSilent).not.toHaveBeenCalled();
            });

            it("renews a token that has run out before a request carries it", async () => {
                mockGetUser.mockResolvedValue({ ...user, expires_in: -10 });
                await refreshTokenSilently();
                mockSigninSilent.mockResolvedValue({ ...user, access_token: "fresh-token" });

                await ensureFreshToken();
                expect(mockSigninSilent).toHaveBeenCalledTimes(1);
                expect(mockSetCustomHeader).toHaveBeenCalledWith(
                    "Authorization",
                    "Bearer fresh-token",
                );
            });

            it("does nothing without a session", async () => {
                clearAuthCache();
                await ensureFreshToken();
                expect(mockSigninSilent).not.toHaveBeenCalled();
            });
        });

        it("uses the existing unexpired user on the normal boot path", async () => {
            mockGetUser.mockResolvedValue(user);

            await expect(refreshTokenSilently()).resolves.toBe(true);
            expect(mockGetUser).toHaveBeenCalledTimes(1);
            expect(mockSigninSilent).not.toHaveBeenCalled();
        });

        it("uses signinSilent after a server rejection so an old token cannot be replayed", async () => {
            const freshUser = {
                access_token: "fresh-token",
                expired: false,
                profile: { sub: "user-1" },
            };
            mockSigninSilent.mockResolvedValue(freshUser);

            await expect(refreshTokenSilently({ ignoreCache: true })).resolves.toBe(true);
            expect(mockGetUser).not.toHaveBeenCalled();
            expect(mockSigninSilent).toHaveBeenCalledTimes(1);
        });

        it("rejects an opaque replacement token after the API rejected the session", async () => {
            mockSigninSilent.mockResolvedValue({
                access_token: "opaque-access-token",
                expired: false,
                profile: { sub: "user-1" },
            });

            await expect(
                refreshTokenSilently({ ignoreCache: true, requireJwt: true }),
            ).resolves.toBe(false);
            expect(mockSetCustomHeader).not.toHaveBeenCalledWith(
                "Authorization",
                expect.anything(),
            );
            expect(mockSetAuth).not.toHaveBeenCalled();
        });

        it("accepts a replacement JWT that identifies its signing key", async () => {
            const jwt = "eyJraWQiOiJ0ZXN0LWtleSJ9.e30.signature";
            mockSigninSilent.mockResolvedValue({
                access_token: jwt,
                expired: false,
                profile: { sub: "user-1" },
            });

            await expect(
                refreshTokenSilently({ ignoreCache: true, requireJwt: true }),
            ).resolves.toBe(true);
            expect(mockSetAuth).toHaveBeenCalledWith(jwt, providerA._id);
        });

        it("refreshes when the stored user is expired", async () => {
            mockGetUser.mockResolvedValue({ access_token: "expired-token", expired: true });
            mockSigninSilent.mockResolvedValue(user);

            await expect(refreshTokenSilently()).resolves.toBe(true);
            expect(mockSigninSilent).toHaveBeenCalledTimes(1);
        });

        it("returns false when silent refresh rejects", async () => {
            mockSigninSilent.mockRejectedValue(new Error("invalid_grant"));

            await expect(refreshTokenSilently({ ignoreCache: true })).resolves.toBe(false);
        });

        it("returns false when no access token is returned", async () => {
            mockSigninSilent.mockResolvedValue({ expired: false });

            await expect(refreshTokenSilently({ ignoreCache: true })).resolves.toBe(false);
        });

        it("single-flights concurrent calls so a rotated refresh token isn't replayed", async () => {
            mockSigninSilent.mockResolvedValue({
                access_token: "fresh-token",
                expired: false,
                profile: { sub: "user-1" },
            });

            const [first, second] = await Promise.all([
                refreshTokenSilently({ ignoreCache: true }),
                refreshTokenSilently({ ignoreCache: true }),
            ]);

            expect(first).toBe(true);
            expect(second).toBe(true);
            expect(mockSigninSilent).toHaveBeenCalledTimes(1);
        });

        it("does not join an in-flight refresh started for a since-superseded manager", async () => {
            mockClearStaleState.mockResolvedValue(undefined);
            mockSigninRedirect.mockResolvedValue(undefined);

            let resolveFirst!: (user: unknown) => void;
            mockSigninSilent.mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        resolveFirst = resolve;
                    }),
            );

            // Starts against provider A's manager and stays pending.
            const firstRefresh = refreshTokenSilently({ ignoreCache: true });

            // A provider switch installs a brand new manager before that settles.
            await loginWithProvider(providerB);

            mockSigninSilent.mockResolvedValueOnce({
                access_token: "b-token",
                expired: false,
                profile: { sub: "user-b" },
            });

            // A caller after the switch must start its own refresh rather than
            // join the stale in-flight one from provider A's manager.
            const secondRefresh = refreshTokenSilently({ ignoreCache: true });

            resolveFirst({ access_token: "a-token", expired: false, profile: { sub: "user-a" } });

            // Provider A's refresh lands after the switch. It must abandon its
            // result: pairing A's token with B's provider id is rejected by the
            // API outright, which reads to the user as a spontaneous logout.
            await expect(firstRefresh).resolves.toBe(false);
            await expect(secondRefresh).resolves.toBe(true);
            expect(mockSigninSilent).toHaveBeenCalledTimes(2);
            expect(activeProviderId.value).toBe(providerB._id);
            expect(mockSetAuth).toHaveBeenLastCalledWith("b-token", providerB._id);
            expect(mockSetAuth).not.toHaveBeenCalledWith("a-token", providerB._id);
        });

        it("keeps the current flight's slot when a superseded refresh settles late", async () => {
            mockClearStaleState.mockResolvedValue(undefined);
            mockSigninRedirect.mockResolvedValue(undefined);

            let resolveA!: (user: unknown) => void;
            mockSigninSilent.mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        resolveA = resolve;
                    }),
            );
            const staleRefresh = refreshTokenSilently({ ignoreCache: true });

            await loginWithProvider(providerB);
            let resolveB!: (user: unknown) => void;
            mockSigninSilent.mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        resolveB = resolve;
                    }),
            );
            const currentRefresh = refreshTokenSilently({ ignoreCache: true });

            // Provider A's abandoned refresh settles first. Releasing the slot here
            // would let the next caller POST provider B's refresh token a second
            // time while B's own request is still open — rotation then invalidates
            // one of them and the user is signed out at random.
            resolveA({ access_token: "a-token", expired: false, profile: { sub: "user-a" } });
            await expect(staleRefresh).resolves.toBe(false);

            const joiner = refreshTokenSilently({ ignoreCache: true });
            resolveB({ access_token: "b-token", expired: false, profile: { sub: "user-b" } });

            await expect(currentRefresh).resolves.toBe(true);
            await expect(joiner).resolves.toBe(true);
            expect(mockSigninSilent).toHaveBeenCalledTimes(2);
        });

        it("does not resurrect a session if logout supersedes an in-flight refresh", async () => {
            let resolveSigninSilent!: (user: unknown) => void;
            mockSigninSilent.mockImplementation(
                () =>
                    new Promise((resolve) => {
                        resolveSigninSilent = resolve;
                    }),
            );

            const refreshPromise = refreshTokenSilently({ ignoreCache: true });

            // Logout happens while the refresh above is still in flight.
            clearAuthCache();

            resolveSigninSilent({
                access_token: "late-token",
                expired: false,
                profile: { sub: "user-1" },
            });

            await expect(refreshPromise).resolves.toBe(false);
            expect(activeProviderId.value).toBeNull();
        });
    });

    describe("setupAuth", () => {
        const appStub = {} as App<Element>;
        const routerStub = {
            replace: vi.fn(() => Promise.resolve(undefined)),
            isReady: vi.fn(() => Promise.resolve()),
        } as unknown as Router;
        const user = { access_token: "boot-token", expired: false, profile: { sub: "user-1" } };

        beforeEach(() => {
            vi.mocked(routerStub.replace).mockClear();
        });

        it("installs the persisted provider and restores an existing user", async () => {
            persistActiveProvider(providerA);
            mockGetUser.mockResolvedValue(user);

            await setupAuth(appStub, routerStub);

            expect(mockUserManager).toHaveBeenCalledTimes(1);
            expect(activeProviderId.value).toBe(providerA._id);
            expect(mockGetUser).toHaveBeenCalledTimes(2);
            expect(mockSigninSilent).not.toHaveBeenCalled();
        });

        it("finishes an authorization-code callback and removes its query parameters", async () => {
            persistActiveProvider(providerA);
            history.replaceState(null, "", "/callback?code=abc&state=xyz#section");
            mockSigninRedirectCallback.mockResolvedValue(user);
            // The manager's own store now holds the just-completed sign-in.
            mockGetUser.mockResolvedValue(user);

            await setupAuth(appStub, routerStub);

            expect(mockSigninRedirectCallback).toHaveBeenCalledTimes(1);
            expect(location.pathname + location.search + location.hash).toBe("/callback#section");
            // refreshTokenSilently() must still run on the callback path.
            expect(mockGetUser).toHaveBeenCalledTimes(1);
            expect(mockSigninSilent).not.toHaveBeenCalled();
        });

        it("returns to the page the login was started from", async () => {
            persistActiveProvider(providerA);
            history.replaceState(null, "", "/?code=abc&state=xyz");
            mockSigninRedirectCallback.mockResolvedValue({
                ...user,
                state: { returnTo: "/eng/restricted-article" },
            });
            mockGetUser.mockResolvedValue(user);

            await setupAuth(appStub, routerStub);
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(routerStub.replace).toHaveBeenCalledWith("/eng/restricted-article");
        });

        it("stays on the callback landing page when no destination was carried", async () => {
            persistActiveProvider(providerA);
            history.replaceState(null, "", "/?code=abc&state=xyz");
            mockSigninRedirectCallback.mockResolvedValue(user);
            mockGetUser.mockResolvedValue(user);

            await setupAuth(appStub, routerStub);
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(routerStub.replace).not.toHaveBeenCalled();
        });

        it("refuses an off-site destination returned with the callback", async () => {
            persistActiveProvider(providerA);
            history.replaceState(null, "", "/?code=abc&state=xyz");
            mockSigninRedirectCallback.mockResolvedValue({
                ...user,
                state: { returnTo: "//evil.example.com/phish" },
            });
            mockGetUser.mockResolvedValue(user);

            await setupAuth(appStub, routerStub);
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(routerStub.replace).not.toHaveBeenCalled();
        });

        it("removes callback parameters before Vue Router is installed", async () => {
            const realRouter = createRouter({
                history: createWebHistory(),
                routes: [{ path: "/:pathMatch(.*)*", component: {} }],
            });
            persistActiveProvider(providerA);
            history.replaceState(null, "", "/callback?code=abc&state=xyz#section");
            mockSigninRedirectCallback.mockResolvedValue(user);
            mockGetUser.mockResolvedValue(user);

            await setupAuth(appStub, realRouter);

            expect(location.pathname + location.search + location.hash).toBe("/callback#section");
        });

        it("re-strips the callback parameters Vue Router's initial navigation restores", async () => {
            persistActiveProvider(providerA);
            history.replaceState(null, "", "/callback?code=abc&state=xyz#section");
            mockSigninRedirectCallback.mockResolvedValue(user);
            mockGetUser.mockResolvedValue(user);

            // Created while the callback query is still on the URL, as it is in
            // production: the router module is imported before setupAuth runs, and
            // it snapshots location.href at creation.
            const snapshottingRouter = createRouter({
                history: createWebHistory(),
                routes: [{ path: "/:pathMatch(.*)*", component: {} }],
            });

            await setupAuth(appStub, snapshottingRouter);

            // Installing the router runs its initial navigation, which writes the
            // snapshotted location — query included — back to the URL.
            createApp({ render: () => null }).use(snapshottingRouter);
            await snapshottingRouter.isReady();
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(location.search).toBe("");
            expect(location.pathname + location.hash).toBe("/callback#section");
        });

        it("reports OIDC boot failures without throwing", async () => {
            persistActiveProvider(providerA);
            const error = new Error("invalid callback");
            mockGetUser.mockRejectedValue(error);

            await expect(setupAuth(appStub, routerStub)).resolves.toBeUndefined();
            expect(Sentry.captureException).toHaveBeenCalledWith(error);
        });

        it("recovers silently from a stale callback replay — no Sentry report when the fallback still finds a session", async () => {
            // A refresh on the callback URL after it already succeeded once
            // retries the same, by-then-consumed code+state — oidc-client-ts
            // throws "No matching state found in storage" for this. Expected
            // and recoverable, so it must not be reported as a Sentry error.
            persistActiveProvider(providerA);
            history.replaceState(null, "", "/callback?code=abc&state=xyz#section");
            const error = new Error("No matching state found in storage");
            mockSigninRedirectCallback.mockRejectedValue(error);
            mockGetUser.mockResolvedValue(user);

            await setupAuth(appStub, routerStub);

            expect(Sentry.captureException).not.toHaveBeenCalled();
            // Must still clean the URL — otherwise every later load retries and
            // fails the exact same way, forever.
            expect(location.pathname + location.search + location.hash).toBe("/callback#section");
            // Falls back to the already-established session instead of leaving
            // the user logged out.
            expect(mockGetUser).toHaveBeenCalled();
        });

        it("reports to Sentry when a failed callback's fallback finds no session either (a genuine failure)", async () => {
            persistActiveProvider(providerA);
            history.replaceState(null, "", "/callback?code=abc&state=xyz#section");
            const error = new Error("No matching state found in storage");
            mockSigninRedirectCallback.mockRejectedValue(error);
            mockGetUser.mockResolvedValue(undefined);

            await setupAuth(appStub, routerStub);

            expect(Sentry.captureException).toHaveBeenCalledWith(error);
        });

        it("does nothing when no provider has been selected", async () => {
            await setupAuth(appStub, routerStub);

            expect(mockUserManager).not.toHaveBeenCalled();
            expect(activeProviderId.value).toBeNull();
        });

        it("strips an unredeemable code from the URL when no provider is selected", async () => {
            history.replaceState(null, "", "/callback?code=abc&state=xyz#section");

            await setupAuth(appStub, routerStub);

            // Nothing is left that can redeem it, and leaving it in the URL keeps
            // an authorization code in history and outbound Referer headers.
            expect(mockUserManager).not.toHaveBeenCalled();
            expect(location.pathname + location.search + location.hash).toBe("/callback#section");
        });

        it("leaves a URL that carries no callback parameters untouched", async () => {
            history.replaceState(null, "", "/dashboard?tab=posts");

            await setupAuth(appStub, routerStub);

            expect(location.pathname + location.search).toBe("/dashboard?tab=posts");
        });

        describe("a login the user backed out of", () => {
            beforeEach(() => {
                mockClearStaleState.mockResolvedValue(undefined);
                mockSigninRedirect.mockResolvedValue(undefined);
                mockGetUser.mockResolvedValue(null);
                mockSigninSilent.mockRejectedValue(new Error("login_required"));
            });

            it("does not tie the next boot to the abandoned provider", async () => {
                await loginWithProvider(providerA);
                // Back from the provider's login page: a fresh boot without a callback.
                await setupAuth(appStub, routerStub);

                expect(isAuthPluginInstalled.value).toBe(false);
                expect(activeProviderId.value).toBeNull();
                expect(readPersistedProvider()).toBeNull();
                expect(hasPersistedSession()).toBe(false);
                expect(localStorage.getItem(PENDING_PROVIDER_KEY)).toBeNull();
            });

            it("lets the user finish signing in with a different provider", async () => {
                await loginWithProvider(providerA);
                await setupAuth(appStub, routerStub);

                await loginWithProvider(providerB);
                history.replaceState(null, "", "/?code=abc&state=xyz");
                mockSigninRedirectCallback.mockResolvedValue(user);
                mockGetUser.mockResolvedValue(user);
                await setupAuth(appStub, routerStub);

                expect(mockUserManager).toHaveBeenLastCalledWith(
                    expect.objectContaining({ client_id: providerB.clientId }),
                );
                expect(activeProviderId.value).toBe(providerB._id);
                expect(readPersistedProvider()?._id).toBe(providerB._id);
                expect(localStorage.getItem(PENDING_PROVIDER_KEY)).toBeNull();
            });

            it("falls back to provider selection when a lapsed session's re-login is abandoned", async () => {
                persistActiveProvider(providerA);
                await setupAuth(appStub, routerStub);
                await useAuth().loginWithRedirect();

                await setupAuth(appStub, routerStub);

                expect(isAuthPluginInstalled.value).toBe(false);
                expect(readPersistedProvider()).toBeNull();
            });

            it("drops a failed callback's provider instead of keeping it as the session", async () => {
                await loginWithProvider(providerA);
                history.replaceState(null, "", "/?code=abc&state=xyz");
                mockSigninRedirectCallback.mockRejectedValue(new Error("access_denied"));

                await setupAuth(appStub, routerStub);

                expect(isAuthPluginInstalled.value).toBe(false);
                expect(readPersistedProvider()).toBeNull();
            });

            it("keeps a shared-device forced re-authentication for the next attempt", async () => {
                localStorage.setItem("forceReauthOnNextLogin", "true");
                await loginWithProvider(providerA);
                await setupAuth(appStub, routerStub);

                await loginWithProvider(providerB);

                expect(mockSigninRedirect).toHaveBeenLastCalledWith(
                    expect.objectContaining({ prompt: "login" }),
                );
            });

            it("releases the provider when the browser restores the page from the back-forward cache", async () => {
                await loginWithProvider(providerA);

                const pageshow = new Event("pageshow");
                Object.defineProperty(pageshow, "persisted", { value: true });
                window.dispatchEvent(pageshow);

                expect(isAuthPluginInstalled.value).toBe(false);
                expect(readPersistedProvider()).toBeNull();
                expect(localStorage.getItem(PENDING_PROVIDER_KEY)).toBeNull();
            });
        });
    });

    describe("useAuth", () => {
        async function signInForLogoutTest() {
            await loginWithProvider(providerA);
            // Main keeps redirects pending until the callback succeeds; these tests
            // exercise logging out of a completed session, rather than a pending login.
            const user = {
                access_token: "logout-test-token",
                expired: false,
                profile: { sub: "user-1" },
            };
            mockSigninRedirectCallback.mockResolvedValue(user);
            mockGetUser.mockResolvedValue(user);
            history.replaceState(null, "", "/?code=test-code&state=test-state");
            await setupAuth(
                {} as App<Element>,
                {
                    isReady: () => Promise.resolve(),
                    replace: () => Promise.resolve(),
                } as unknown as Router,
            );
        }

        it("refuses offline logout inside the auth function without changing credentials or activity", async () => {
            await signInForLogoutTest();
            isConnected.value = false;
            expect(await useAuth().logout()).toBe(false);
            expect(mockFlushActivity).not.toHaveBeenCalled();
            expect(mockClearActivity).not.toHaveBeenCalled();
            expect(mockSignoutRedirect).not.toHaveBeenCalled();
            expect(mockNotify).toHaveBeenCalledWith(
                expect.objectContaining({ id: "no-internet-connection-logout" }),
            );
            expect(readPersistedProvider()).not.toBeNull();
        });

        it("keeps the session and data when the unsent warning is cancelled", async () => {
            await signInForLogoutTest();
            mockFlushActivity.mockResolvedValue(false);
            const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
            expect(await useAuth().logout()).toBe(false);
            expect(mockFlushActivity).toHaveBeenCalledWith(3000);
            expect(confirm).toHaveBeenCalledTimes(1);
            expect(mockClearActivity).not.toHaveBeenCalled();
            expect(readPersistedProvider()).not.toBeNull();
            confirm.mockRestore();
        });

        it("clears activity before credentials only after the unsent warning is accepted", async () => {
            await signInForLogoutTest();
            mockFlushActivity.mockResolvedValue(false);
            const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
            mockClearActivity.mockImplementation(async () => {
                expect(readPersistedProvider()).not.toBeNull();
                expect(mockSuspendActivity).toHaveBeenCalled();
            });
            expect(await useAuth().logout()).toBe(true);
            expect(mockClearActivity).toHaveBeenCalledTimes(1);
            expect(readPersistedProvider()).toBeNull();
            expect(mockSignoutRedirect).toHaveBeenCalledTimes(1);
            confirm.mockRestore();
        });

        it("retains activity if connectivity is lost while flushing", async () => {
            await signInForLogoutTest();
            mockFlushActivity.mockImplementation(async () => {
                isConnected.value = false;
                return false;
            });
            expect(await useAuth().logout()).toBe(false);
            expect(mockClearActivity).not.toHaveBeenCalled();
            expect(readPersistedProvider()).not.toBeNull();
        });

        it("delegates explicit login and logout to the installed OIDC manager", async () => {
            mockClearStaleState.mockResolvedValue(undefined);
            mockSigninRedirect.mockResolvedValue(undefined);
            mockSignoutRedirect.mockResolvedValue(undefined);
            await loginWithProvider(providerA);
            mockSigninRedirect.mockClear();

            const auth = useAuth();
            await auth.loginWithRedirect();
            await auth.logout();

            expect(mockSigninRedirect).toHaveBeenCalledTimes(1);
            expect(mockSignoutRedirect).toHaveBeenCalledTimes(1);
        });

        it("carries id_token_hint captured before the cache is wiped", async () => {
            await loginWithProvider(providerA);
            const userLoaded = mockAddUserLoaded.mock.calls.at(-1)?.[0];
            userLoaded?.({
                access_token: "a-token",
                id_token: "an-id-token",
                expired: false,
                profile: { sub: "user-a" },
            });

            await useAuth().logout();

            // clearAuthCache() wipes the user before the redirect is issued, so the
            // hint has to be read first or the provider gets a bare signout.
            expect(mockSignoutRedirect).toHaveBeenCalledWith({ id_token_hint: "an-id-token" });
        });

        it("is inert before a provider has been installed", async () => {
            const { loginWithRedirect, logout } = useAuth();

            await expect(logout()).resolves.toBe(false);
            expect(loginWithRedirect()).toBeUndefined();
            expect(mockSignoutRedirect).not.toHaveBeenCalled();
            expect(mockSigninRedirect).not.toHaveBeenCalled();
        });

        it("reloads locally when the IdP signout redirect fails (e.g. no end_session_endpoint)", async () => {
            mockClearStaleState.mockResolvedValue(undefined);
            mockSigninRedirect.mockResolvedValue(undefined);
            mockSignoutRedirect.mockRejectedValue(new Error("No end session endpoint"));
            await loginWithProvider(providerA);

            const originalLocation = window.location;
            const reload = vi.fn();
            Object.defineProperty(window, "location", {
                writable: true,
                value: { reload },
            });

            await useAuth().logout();

            expect(reload).toHaveBeenCalledTimes(1);

            Object.defineProperty(window, "location", {
                writable: true,
                value: originalLocation,
            });
        });
    });

    describe("shared-device sign-out (forceReauthOnNextLogin)", () => {
        beforeEach(async () => {
            mockClearStaleState.mockResolvedValue(undefined);
            mockSigninRedirect.mockResolvedValue(undefined);
            mockSignoutRedirect.mockResolvedValue(undefined);
            await loginWithProvider(providerA);
        });

        it("forces prompt=login on the next unprompted login after a flagged logout", async () => {
            await useAuth().logout({ forceReauthOnNextLogin: true });

            mockSigninRedirect.mockClear();
            await loginWithProvider(providerB);

            expect(mockSigninRedirect).toHaveBeenCalledWith({ prompt: "login" });
        });

        it("does not look for the flag where localStorage does not exist", async () => {
            vi.stubGlobal("localStorage", undefined);
            try {
                await loginWithProvider(providerA);

                expect(mockSigninRedirect).toHaveBeenLastCalledWith({});
            } finally {
                vi.unstubAllGlobals();
            }
        });

        it("still signs out when the shared-device flag cannot be written", async () => {
            await loginWithProvider(providerA);
            const setItem = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
                throw new Error("QuotaExceededError");
            });
            try {
                await useAuth().logout({ forceReauthOnNextLogin: true });
            } finally {
                setItem.mockRestore();
            }

            // The flag is hardening; losing it must not strand the user signed in.
            expect(mockSignoutRedirect).toHaveBeenCalled();
        });

        it("does not force a prompt after a plain logout", async () => {
            await useAuth().logout();

            mockSigninRedirect.mockClear();
            await loginWithProvider(providerB);

            expect(mockSigninRedirect).toHaveBeenCalledWith({});
        });

        it("consumes the flag after one use", async () => {
            await useAuth().logout({ forceReauthOnNextLogin: true });
            await loginWithProvider(providerB);

            mockSigninRedirect.mockClear();
            await loginWithProvider(providerA);

            expect(mockSigninRedirect).toHaveBeenCalledWith({});
        });

        it("leaves the flag pending when the caller already requests an explicit prompt", async () => {
            await useAuth().logout({ forceReauthOnNextLogin: true });

            // Simulates a session-recovery call site (main.ts) that already
            // passes its own prompt — not the "next person logs in" path.
            await loginWithProvider(providerB, { prompt: "select_account" });
            expect(mockSigninRedirect).toHaveBeenLastCalledWith({ prompt: "select_account" });

            mockSigninRedirect.mockClear();
            await loginWithProvider(providerA);

            expect(mockSigninRedirect).toHaveBeenCalledWith({ prompt: "login" });
        });
    });

    describe("clearAuthCache", () => {
        it("clears OIDC state, legacy Auth0 state, headers, and provider selection", () => {
            localStorage.setItem("oidc.user:https://issuer:client", "user");
            sessionStorage.setItem("oidc.pending", "state");
            localStorage.setItem("@@auth0spajs@@::client::aud::scope", "legacy-user");
            sessionStorage.setItem("a0.spajs.txs.client", "legacy-state");
            localStorage.setItem("unrelated", "keep");
            sessionStorage.setItem("unrelated", "keep");
            persistActiveProvider(providerA);
            activeProviderId.value = providerA._id;

            clearAuthCache();

            expect(activeProviderId.value).toBeNull();
            expect(isAuthPluginInstalled.value).toBe(false);
            expect(localStorage.getItem(ACTIVE_PROVIDER_KEY)).toBeNull();
            expect(localStorage.getItem("oidc.user:https://issuer:client")).toBeNull();
            expect(sessionStorage.getItem("oidc.pending")).toBeNull();
            expect(localStorage.getItem("@@auth0spajs@@::client::aud::scope")).toBeNull();
            expect(sessionStorage.getItem("a0.spajs.txs.client")).toBeNull();
            expect(localStorage.getItem("unrelated")).toBe("keep");
            expect(sessionStorage.getItem("unrelated")).toBe("keep");
        });

        it("strips the socket's credentials so a later reconnect can't carry them", () => {
            clearAuthCache();

            expect(mockSetAuth).toHaveBeenCalledWith("", null);
            expect(mockRemoveCustomHeader).toHaveBeenCalledWith("Authorization");
            expect(mockRemoveCustomHeader).toHaveBeenCalledWith("x-auth-provider-id");
        });

        it("clears an abandoned login's PKCE state, which oidc-client-ts keeps in localStorage", () => {
            // oidc-client-ts stores signin state under `oidc.<state-id>` in
            // localStorage, next to the `oidc.user:` entry. Sweeping only the
            // user prefix leaves every abandoned login's code_verifier behind.
            localStorage.setItem("oidc.b8f3c1de9a", '{"code_verifier":"secret"}');

            clearAuthCache();

            expect(localStorage.getItem("oidc.b8f3c1de9a")).toBeNull();
        });

        it("completes even when removing the provider key throws", () => {
            const removeItem = vi
                .spyOn(localStorage, "removeItem")
                .mockImplementation((key: string) => {
                    if (key === ACTIVE_PROVIDER_KEY) throw new Error("SecurityError");
                });
            try {
                expect(() => clearAuthCache()).not.toThrow();
                expect(removeItem).toHaveBeenCalledWith(ACTIVE_PROVIDER_KEY);
                expect(activeProviderId.value).toBeNull();
            } finally {
                removeItem.mockRestore();
            }
        });

        it("removes the installed manager so a later refresh is safe", async () => {
            mockClearStaleState.mockResolvedValue(undefined);
            mockSigninRedirect.mockResolvedValue(undefined);
            await loginWithProvider(providerA);
            clearAuthCache();

            await expect(refreshTokenSilently()).resolves.toBe(false);
        });
    });

    describe("provider identity", () => {
        beforeEach(() => {
            mockClearStaleState.mockResolvedValue(undefined);
            mockSigninRedirect.mockResolvedValue(undefined);
        });

        it("sends a token and the provider id it was issued for together", async () => {
            await loginWithProvider(providerA);
            mockGetUser.mockResolvedValue({
                access_token: "a-token",
                expired: false,
                profile: { sub: "user-a" },
            });

            await expect(refreshTokenSilently()).resolves.toBe(true);

            // The API rejects a token that arrives without its provider outright,
            // so the pair must never be split.
            expect(mockSetAuth).toHaveBeenLastCalledWith("a-token", providerA._id);
            expect(activeProviderId.value).toBe(providerA._id);
            // REST carries the same token as the socket handshake.
            expect(mockSetCustomHeader).toHaveBeenCalledWith("Authorization", "Bearer a-token");
            expect(mockSetCustomHeader).toHaveBeenCalledWith("x-auth-provider-id", providerA._id);
            // A fresh token is worthless until the rejected connection is retried.
            expect(mockReconnect).toHaveBeenCalled();
        });

        it("re-asserts the provider id when a failed sign-in cleared it", async () => {
            await loginWithProvider(providerA);
            // Mirrors the state left by a sign-in that installed a manager but
            // could not complete: the header is cleared, the manager stays.
            activeProviderId.value = null;
            mockGetUser.mockResolvedValue({
                access_token: "a-token",
                expired: false,
                profile: { sub: "user-a" },
            });

            await expect(refreshTokenSilently()).resolves.toBe(true);

            expect(mockSetAuth).toHaveBeenLastCalledWith("a-token", providerA._id);
            expect(mockSetAuth).not.toHaveBeenCalledWith("a-token", null);
            expect(activeProviderId.value).toBe(providerA._id);
            expect(mockSetCustomHeader).toHaveBeenCalledWith("x-auth-provider-id", providerA._id);
        });

        it("ignores user events from a manager the user has switched away from", async () => {
            await loginWithProvider(providerA);
            const providerAUserLoaded = mockAddUserLoaded.mock.calls.at(-1)?.[0];
            await loginWithProvider(providerB);
            const providerBUserLoaded = mockAddUserLoaded.mock.calls.at(-1)?.[0];

            providerBUserLoaded?.({
                access_token: "b-token",
                expired: false,
                profile: { sub: "user-b" },
            });
            // A late signinSilent on the abandoned provider still fires its
            // events; they must not overwrite the current session.
            providerAUserLoaded?.({
                access_token: "a-token",
                expired: false,
                profile: { sub: "user-a" },
            });

            expect(isAuthenticated.value).toBe(true);
            expect(user.value?.sub).toBe("user-b");
        });

        it("still clears the session when the current manager unloads its user", async () => {
            await loginWithProvider(providerA);
            const userLoaded = mockAddUserLoaded.mock.calls.at(-1)?.[0];
            const userUnloaded = mockAddUserUnloaded.mock.calls.at(-1)?.[0];

            userLoaded?.({ access_token: "a-token", expired: false, profile: { sub: "user-a" } });
            expect(isAuthenticated.value).toBe(true);

            userUnloaded?.();

            expect(isAuthenticated.value).toBe(false);
        });

        it("ignores an unload from a manager the user has switched away from", async () => {
            await loginWithProvider(providerA);
            const providerAUserUnloaded = mockAddUserUnloaded.mock.calls.at(-1)?.[0];
            await loginWithProvider(providerB);
            const providerBUserLoaded = mockAddUserLoaded.mock.calls.at(-1)?.[0];

            providerBUserLoaded?.({
                access_token: "b-token",
                expired: false,
                profile: { sub: "user-b" },
            });
            // The abandoned manager unloads its own user on teardown; that must
            // not sign out the provider the user actually switched to.
            providerAUserUnloaded?.();

            expect(isAuthenticated.value).toBe(true);
            expect(user.value?.sub).toBe("user-b");
        });

        it("makes a cleared manager's late user events inert", async () => {
            await loginWithProvider(providerA);
            const userLoaded = mockAddUserLoaded.mock.calls.at(-1)?.[0];

            clearAuthCache();
            // A signinSilent still in flight when the cache was cleared fires its
            // events regardless; it must not restore the session just left.
            userLoaded?.({ access_token: "a-token", expired: false, profile: { sub: "user-a" } });

            expect(isAuthenticated.value).toBe(false);
        });

        it("keeps an explicit scheme and strips repeated trailing slashes", async () => {
            await loginWithProvider({ ...providerA, domain: "https://acme.example.com//" });

            expect(mockUserManager).toHaveBeenLastCalledWith(
                expect.objectContaining({ authority: "https://acme.example.com" }),
            );
        });

        it("normalises a trailing slash out of a scheme-less provider domain", async () => {
            await loginWithProvider({ ...providerA, domain: "acme.auth0.com/" });

            // A trailing slash would yield `…com//.well-known/openid-configuration`.
            expect(mockUserManager).toHaveBeenLastCalledWith(
                expect.objectContaining({ authority: "https://acme.auth0.com" }),
            );
        });
    });

    it("opens the provider selection modal", () => {
        openProviderModal();

        expect(showProviderSelectionModal.value).toBe(true);
    });

    it("redeems a callback the packaged app persisted while it was backgrounded", async () => {
        const consumePendingCallback = vi
            .fn()
            .mockResolvedValue("https://app.luminary.org/callback?code=abc&state=xyz");
        const app = createApp({ render: () => null });
        app.provide(AuthFlowKey, {
            signoutNavigates: false,
            redirectUri: () => "app://callback",
            postLogoutRedirectUri: () => "app://callback",
            signin: vi.fn(),
            signout: vi.fn(),
            consumePendingCallback,
        });
        const router = {
            replace: vi.fn(() => Promise.resolve(undefined)),
            isReady: vi.fn(() => Promise.resolve()),
        } as unknown as Router;
        const recoveredUser = {
            access_token: "recovered-token",
            expired: false,
            profile: { sub: "user-1" },
        };
        persistActiveProvider(providerA);
        mockSigninRedirectCallback.mockResolvedValue(recoveredUser);
        mockGetUser.mockResolvedValue(recoveredUser);

        await setupAuth(app, router);

        expect(consumePendingCallback).toHaveBeenCalledTimes(1);
        expect(mockSigninRedirectCallback).toHaveBeenCalledWith(
            "https://app.luminary.org/callback?code=abc&state=xyz",
        );
    });
});
