import "fake-indexeddb/auto";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { computed, defineComponent, h, nextTick } from "vue";
import waitForExpect from "wait-for-expect";
import MediaPlayerWrapper from "../MediaPlayerWrapper.vue";
import { mockEnglishContentDto } from "@/tests/mockdata";
import { VideoPlayerKey } from "@/build-time/contracts/video-player/token";
import { shareImageUrl } from "@/composables/useSocialShare";
import { dataSaverLevel, userDataSaverEnabled, youtubeAlwaysAllow } from "@/globalConfig";
import { fallbackArtworkDataUrl } from "@/util/fallbackArtwork";
import { mediaSourceFor } from "@/util/mediaSource";
import {
    connectionSpeed,
    hasMeasuredConnectionSpeed,
} from "@/composables/useNetworkSpeedEstimator";

/**
 * What is left to test here is Luminary's half of playback: which URL is played,
 * where the key comes from, and what a resume point and a finished video mean.
 *
 * The player itself — control bar, auto-hide, keep-alive, rotation, audio-track
 * selection, audio-only mode, the YouTube branch — belongs to
 * `player-web` and is tested there. Reaching through this component to
 * assert on it would be testing someone else's library through a keyhole.
 */
const seekMock = vi.hoisted(() => vi.fn());
/** The player's controller, holding a height cap in place as hls.js and ExoPlayer do. */
const controllerMock = vi.hoisted(() => ({
    canCapInPlace: true,
    setMaxHeight: vi.fn(() => true),
    setQuality: vi.fn(),
}));
/** What the player's state says, for the watchers that read it; `undefined` is a player with none yet. */
const playerStateMock = vi.hoisted(() => ({
    current: undefined as undefined | Record<string, unknown>,
}));
const playMock = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
const pauseMock = vi.hoisted(() => vi.fn());
const enterFullscreenMock = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const exitFullscreenMock = vi.hoisted(() => vi.fn());
const fetchHlsKeyMock = vi.hoisted(() => vi.fn());

// Built inside the factory: vi.mock is hoisted above the imports, so a stub
// defined at module scope is not there yet when the factory runs.
vi.mock("@/util/fallbackArtwork", () => ({
    fallbackArtworkDataUrl: vi.fn(() => Promise.resolve(undefined)),
}));

vi.mock("@luminary-media-converter/player-web", async () => {
    const { defineComponent, h } = await import("vue");
    return {
        AUDIO_ONLY_ANGLE_ID: "__audio__",
        isYouTubeUrl: (url: string | undefined) => {
            try {
                return !!url && /(^|\.)youtube\.com$/.test(new URL(url).hostname);
            } catch {
                return false;
            }
        },
        LuminaryPlayer: defineComponent({
            name: "LuminaryPlayer",
            props: {
                source: { type: Object, required: true },
                preferredLanguage: { type: String, default: undefined },
                controls: { type: Object, default: undefined },
                messages: { type: Object, default: undefined },
                controllerOptions: { type: Object, default: undefined },
                upNext: { type: Array, default: undefined },
                nextUp: { type: Array, default: undefined },
            },
            emits: [
                "loadedmetadata",
                "timeupdate",
                "ended",
                "upnextselect",
                "nextupselect",
                "nextupdismiss",
            ],
            setup(_props, { expose }) {
                expose({
                    get state() {
                        return playerStateMock.current;
                    },
                    controller: controllerMock,
                    seek: seekMock,
                    play: playMock,
                    pause: pauseMock,
                    enterFullscreen: enterFullscreenMock,
                    exitFullscreen: exitFullscreenMock,
                    inlineActive: true,
                });
                // A real `<video>`, so the Matomo scan has something to title.
                return () => h("div", { class: "luminary-player-stub" }, [h("video")]);
            },
        }),
    };
});

vi.mock("@/composables/useBucketInfo", () => ({
    useBucketInfo: () => ({ bucketBaseUrl: computed(() => "https://bucket.example.com") }),
}));
// The app's player UI re-exports the mocked engine's stand-ins.
vi.mock("@/media-player/player", () => import("@luminary-media-converter/player-web"));
vi.mock("@/media-player/player/components/LuminaryPlayer.vue", async () => ({
    __esModule: true,
    default: (await import("@luminary-media-converter/player-web")).LuminaryPlayer,
}));

vi.mock("luminary-shared", async (importOriginal) => ({
    ...(await importOriginal<typeof import("luminary-shared")>()),
    fetchHlsKey: fetchHlsKeyMock,
}));

const setMediaProgressMock = vi.hoisted(() => vi.fn());
const getMediaProgressMock = vi.hoisted(() => vi.fn(() => 0));
const isMediaFinishedMock = vi.hoisted(() => vi.fn(() => false));
vi.mock("@/contentProgress", () => ({
    setMediaProgress: setMediaProgressMock,
    getMediaProgress: getMediaProgressMock,
    isMediaFinished: isMediaFinishedMock,
    MIN_MEDIA_PROGRESS_SECONDS: 60,
    mediaProgressKey: (mediaId: string, contentId: string) => `${mediaId}|${contentId}`,
}));

const recordAffinityMock = vi.hoisted(() => vi.fn());
vi.mock("@/recommendation/affinityStore", () => ({ recordAffinity: recordAffinityMock }));
vi.mock("@/recommendation/defaultAffinityStore", () => ({
    affinityConfig: computed(() => ({ eventWeight: { completion: 5 } })),
}));
const ensureUserActivityMock = vi.hoisted(() => vi.fn());
vi.mock("@/userActivity/store", () => ({ ensureUserActivity: ensureUserActivityMock }));

const RELATIVE = "/media/abc/master.m3u8";
const ABSOLUTE = "https://bucket.example.com/media/abc/master.m3u8";

function content(overrides: Record<string, unknown> = {}) {
    return {
        ...mockEnglishContentDto,
        parentMediaBucketId: "bucket-1",
        parentMedia: { hlsUrl: RELATIVE },
        video: undefined,
        ...overrides,
    } as any;
}

async function mountPlayer(
    overrides: Record<string, unknown> = {},
    props: Record<string, unknown> = {},
) {
    const wrapper = mount(MediaPlayerWrapper, {
        props: { content: content(overrides), language: "en", ...props },
        global: { stubs: { LImage: true } },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    return wrapper;
}

const stub = (wrapper: any) => wrapper.findComponent({ name: "LuminaryPlayer" });

beforeEach(() => {
    vi.clearAllMocks();
    getMediaProgressMock.mockReturnValue(0);
    isMediaFinishedMock.mockReturnValue(false);
    fetchHlsKeyMock.mockResolvedValue(undefined);
});

describe("MediaPlayerWrapper", () => {
    describe("media analytics", () => {
        it("hands the video to Matomo once the player has rendered", async () => {
            const paq: unknown[][] = [];
            (window as any)._paq = paq;

            await mountPlayer();

            expect(paq).toContainEqual(["MediaAnalytics::enableMediaAnalytics"]);
            expect(paq.some((c) => c[0] === "MediaAnalytics::scanForMedia")).toBe(true);
        });

        it("titles the video element itself, which is what the scan reads", async () => {
            (window as any)._paq = [];

            const wrapper = await mountPlayer();

            expect(wrapper.find("video").attributes("data-matomo-title")).toBe(
                mockEnglishContentDto.title,
            );
        });

        it("follows a title edited while the same video is playing", async () => {
            // main bound the attribute on its own <video>, so a synced title change
            // reapplied itself. The element is the player's now, so this has to.
            (window as any)._paq = [];
            const wrapper = await mountPlayer();

            await wrapper.setProps({ content: content({ title: "Renamed in the CMS" }) });
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(wrapper.find("video").attributes("data-matomo-title")).toBe(
                "Renamed in the CMS",
            );
        });

        it("says nothing when there is no video to report on", async () => {
            const paq: unknown[][] = [];
            (window as any)._paq = paq;

            await mountPlayer({ parentMedia: undefined });

            expect(paq).toHaveLength(0);
        });
    });

    it("resolves a bucket-relative URL to a fetchable one", async () => {
        const wrapper = await mountPlayer();

        expect(stub(wrapper).props("source").masterUrl).toBe(ABSOLUTE);
    });

    it("offers the chapters file beside the master, in English, the one language there is", async () => {
        const wrapper = await mountPlayer();

        expect(stub(wrapper).props("source").sidecars.chapters).toEqual([
            { lang: "en", url: "https://bucket.example.com/media/abc/chapters/en.vtt" },
        ]);
    });

    it("offers the scrub frames file beside the master", async () => {
        const wrapper = await mountPlayer();

        expect(stub(wrapper).props("source").sidecars.thumbnails).toEqual({
            url: "https://bucket.example.com/media/abc/thumbnails/thumbnails.vtt",
        });
    });

    it("offers the waveform file beside the master", async () => {
        const wrapper = await mountPlayer();

        expect(stub(wrapper).props("source").sidecars.waveform).toEqual({
            url: "https://bucket.example.com/media/abc/waveform.json",
        });
    });

    it("offers English to a viewer in another language too: their chapters are the English ones", async () => {
        const wrapper = await mountPlayer({}, { language: "fr" });

        expect(stub(wrapper).props("source").sidecars.chapters).toEqual([
            { lang: "en", url: "https://bucket.example.com/media/abc/chapters/en.vtt" },
        ]);
    });

    it("renders no player when the document carries no video", async () => {
        const wrapper = await mountPlayer({ parentMedia: undefined });

        expect(stub(wrapper).exists()).toBe(false);
    });

    it("passes the viewer's language through for audio-track selection", async () => {
        const wrapper = await mountPlayer();

        expect(stub(wrapper).props("preferredLanguage")).toBe("en");
    });

    it("hands the player its own strings through the app's translations, not the player's English", async () => {
        const wrapper = await mountPlayer();

        const messages = stub(wrapper).props("messages");
        expect(messages.comingSoon).toContain("video_player.coming_soon");
        expect(messages.retry).toContain("video_player.retry");
        expect(messages.skipBack).toContain("media_player.skip_back");
    });

    describe("in the media player", () => {
        it("bares the frame: the media player draws the transport and the audio / video switch", async () => {
            const wrapper = await mountPlayer();

            // The subtitles menu is on, and shows only for a stream that has subtitles.
            expect(stub(wrapper).props("controls")).toEqual({
                subtitlesMenu: true,
                audioVideoToggle: false,
                windowedControls: false,
            });
        });

        describe("what the connection says", () => {
            afterEach(() => {
                userDataSaverEnabled.value = false;
                hasMeasuredConnectionSpeed.value = false;
            });

            it("caps the picture at 360p under Data Saver, and not otherwise", async () => {
                expect(stub(await mountPlayer()).props("source").maxHeight).toBeUndefined();

                userDataSaverEnabled.value = true;
                expect(stub(await mountPlayer()).props("source").maxHeight).toBe(360);
            });

            it("asks for the cap in place, and moves it at once with the setting", async () => {
                controllerMock.setMaxHeight.mockClear();
                userDataSaverEnabled.value = true;
                const wrapper = await mountPlayer();
                expect(stub(wrapper).props("source")).toMatchObject({
                    maxHeight: 360,
                    maxHeightInPlace: true,
                });
                userDataSaverEnabled.value = false;
                await flushPromises();
                expect(controllerMock.setMaxHeight).toHaveBeenLastCalledWith(null);
                expect(wrapper.vm.syncDataSaverCap()).toBe(false);
                userDataSaverEnabled.value = true;
                await flushPromises();
                expect(controllerMock.setMaxHeight).toHaveBeenLastCalledWith(360);
            });

            describe("the quality cap while minimised, and in full screen", () => {
                const heights = [720, 480, 360, 240, 144];
                const setFullscreen = async (on: boolean) => {
                    const element = on ? document.body : null;
                    Object.defineProperty(document, "fullscreenElement", {
                        configurable: true,
                        get: () => element,
                    });
                    document.dispatchEvent(new Event("fullscreenchange"));
                    await flushPromises();
                };
                beforeEach(() => {
                    playerStateMock.current = {
                        qualities: heights.map((height) => ({ id: String(height), height })),
                    };
                    controllerMock.setMaxHeight.mockClear();
                });
                afterEach(async () => {
                    playerStateMock.current = undefined;
                    await setFullscreen(false);
                });

                it("drops to the lowest rendition when minimised, and back when opened", async () => {
                    const wrapper = await mountPlayer({}, { minimised: false });
                    // Mounting settles the Data Saver cap; only what follows counts.
                    controllerMock.setMaxHeight.mockClear();
                    await wrapper.setProps({ minimised: true });
                    expect(controllerMock.setMaxHeight).toHaveBeenLastCalledWith(144);
                    await wrapper.setProps({ minimised: false });
                    expect(controllerMock.setMaxHeight).toHaveBeenLastCalledWith(null);
                });

                it("lifts the minimised cap for full screen, and puts it back on leaving it", async () => {
                    const wrapper = await mountPlayer({}, { minimised: false });
                    // Mounting settles the Data Saver cap; only what follows counts.
                    controllerMock.setMaxHeight.mockClear();
                    await wrapper.setProps({ minimised: true });
                    expect(controllerMock.setMaxHeight).toHaveBeenLastCalledWith(144);
                    await setFullscreen(true);
                    expect(controllerMock.setMaxHeight).toHaveBeenLastCalledWith(null);
                    await setFullscreen(false);
                    expect(controllerMock.setMaxHeight).toHaveBeenLastCalledWith(144);
                });

                it("in full screen, lifts the minimised cap only as far as Data Saver allows", async () => {
                    userDataSaverEnabled.value = true;
                    const wrapper = await mountPlayer({}, { minimised: false });
                    // Mounting settles the Data Saver cap; only what follows counts.
                    controllerMock.setMaxHeight.mockClear();
                    await wrapper.setProps({ minimised: true });
                    expect(controllerMock.setMaxHeight).toHaveBeenLastCalledWith(144);
                    await setFullscreen(true);
                    expect(controllerMock.setMaxHeight).toHaveBeenLastCalledWith(360);
                });

                it("never caps a player that goes full screen while open", async () => {
                    const wrapper = await mountPlayer({}, { minimised: false });
                    // Mounting settles the Data Saver cap; only what follows counts.
                    controllerMock.setMaxHeight.mockClear();
                    await setFullscreen(true);
                    await wrapper.setProps({ minimised: true });
                    expect(controllerMock.setMaxHeight).not.toHaveBeenCalled();
                    await setFullscreen(false);
                    expect(controllerMock.setMaxHeight).toHaveBeenLastCalledWith(144);
                });
            });

            describe("the sound alone while minimised, where the engine hands over without a gap", () => {
                const mock = controllerMock as typeof controllerMock & {
                    canHandOverWarm?: boolean;
                    setAngle?: ReturnType<typeof vi.fn<[string], Promise<void>>>;
                };
                beforeEach(() => {
                    mock.canHandOverWarm = true;
                    mock.setAngle = vi.fn(async (id: string) => {
                        playerStateMock.current!.activeAngleId = id;
                    });
                    playerStateMock.current = {
                        activeAngleId: "angle_0",
                        duration: 120,
                        qualities: [{ id: "720", height: 720 }],
                    };
                    controllerMock.setMaxHeight.mockClear();
                });
                afterEach(() => {
                    delete mock.canHandOverWarm;
                    delete mock.setAngle;
                    playerStateMock.current = undefined;
                    dataSaverLevel.value = null;
                    vi.useRealTimers();
                });
                const minimise = async (wrapper: ReturnType<typeof mount>, minimised: boolean) => {
                    await wrapper.setProps({ minimised });
                    await vi.advanceTimersByTimeAsync(0);
                };

                it("plays the sound alone 2 s after minimising, and the camera again when opened", async () => {
                    const wrapper = await mountPlayer({}, { minimised: false });
                    vi.useFakeTimers();
                    // Mounting settles the Data Saver cap; only what follows counts.
                    controllerMock.setMaxHeight.mockClear();
                    await minimise(wrapper, true);
                    await vi.advanceTimersByTimeAsync(1999);
                    expect(mock.setAngle).not.toHaveBeenCalled();
                    await vi.advanceTimersByTimeAsync(1);
                    expect(mock.setAngle).toHaveBeenLastCalledWith("__audio__");
                    expect(
                        (wrapper.vm as unknown as { minimisedSound: boolean }).minimisedSound,
                    ).toBe(true);
                    // No quality cap: the picture is not fetched at all.
                    expect(controllerMock.setMaxHeight).not.toHaveBeenCalled();

                    await minimise(wrapper, false);
                    expect(mock.setAngle).toHaveBeenLastCalledWith("angle_0");
                    expect(
                        (wrapper.vm as unknown as { minimisedSound: boolean }).minimisedSound,
                    ).toBe(false);
                });

                it("keeps the picture when opened again within 2 s", async () => {
                    const wrapper = await mountPlayer({}, { minimised: false });
                    vi.useFakeTimers();
                    await minimise(wrapper, true);
                    await vi.advanceTimersByTimeAsync(1000);
                    await minimise(wrapper, false);
                    await vi.advanceTimersByTimeAsync(5000);
                    expect(mock.setAngle).not.toHaveBeenCalled();
                });

                it("leaves a live stream, and sound the viewer chose, as they are", async () => {
                    playerStateMock.current!.live = true;
                    const live = await mountPlayer({}, { minimised: false });
                    vi.useFakeTimers();
                    await minimise(live, true);
                    await vi.advanceTimersByTimeAsync(3000);
                    vi.useRealTimers();
                    live.unmount();

                    playerStateMock.current = {
                        activeAngleId: "__audio__",
                        duration: 120,
                        qualities: [],
                    };
                    const sound = await mountPlayer({ _id: "chosen-sound" }, { minimised: false });
                    vi.useFakeTimers();
                    await minimise(sound, true);
                    await vi.advanceTimersByTimeAsync(3000);
                    expect(mock.setAngle).not.toHaveBeenCalled();
                });

                it("keeps the sound when opened if Data Saver went to Strict meanwhile", async () => {
                    const wrapper = await mountPlayer({}, { minimised: false });
                    vi.useFakeTimers();
                    await minimise(wrapper, true);
                    await vi.advanceTimersByTimeAsync(2000);
                    expect(mock.setAngle).toHaveBeenLastCalledWith("__audio__");
                    dataSaverLevel.value = "strict";
                    await minimise(wrapper, false);
                    expect(mock.setAngle).toHaveBeenCalledTimes(1);
                });
            });

            it("where the engine cannot cap in place, reloads in place to set or lift the cap", async () => {
                controllerMock.canCapInPlace = false;
                try {
                    userDataSaverEnabled.value = false;
                    const wrapper = await mountPlayer();
                    expect(stub(wrapper).props("source").maxHeight).toBeUndefined();
                    userDataSaverEnabled.value = true;
                    expect(wrapper.vm.syncDataSaverCap()).toBe(true);
                    await flushPromises();
                    expect(stub(wrapper).props("source")).toMatchObject({
                        maxHeight: 360,
                        preservePosition: true,
                    });
                    expect(wrapper.vm.syncDataSaverCap()).toBe(false);
                    userDataSaverEnabled.value = false;
                    expect(wrapper.vm.syncDataSaverCap()).toBe(true);
                    await flushPromises();
                    expect(stub(wrapper).props("source").maxHeight).toBeUndefined();
                } finally {
                    controllerMock.canCapInPlace = true;
                }
            });

            it("turns background chunk warming off under Data Saver, and leaves it on otherwise", async () => {
                expect(stub(await mountPlayer()).props("controllerOptions")).toMatchObject({
                    prefetch: { enabled: true },
                });

                userDataSaverEnabled.value = true;
                expect(stub(await mountPlayer()).props("controllerOptions")).toMatchObject({
                    prefetch: { enabled: false },
                });
            });

            it("starts the player's ABR from the measured speed in bits per second", async () => {
                connectionSpeed.value = 2.5;
                hasMeasuredConnectionSpeed.value = true;

                expect(stub(await mountPlayer()).props("source").bandwidthEstimate).toBe(2_500_000);
            });

            it("always sends an estimate: the browser's downlink before a reading, else one megabit", async () => {
                connectionSpeed.value = 10;
                hasMeasuredConnectionSpeed.value = false;
                expect(stub(await mountPlayer()).props("source").bandwidthEstimate).toBe(1_000_000);

                vi.stubGlobal("navigator", { ...navigator, connection: { downlink: 4.5 } });
                try {
                    expect(stub(await mountPlayer()).props("source").bandwidthEstimate).toBe(
                        4_500_000,
                    );
                } finally {
                    vi.unstubAllGlobals();
                }
            });

            it("does not reload the stream when a later probe changes the speed", async () => {
                connectionSpeed.value = 2.5;
                hasMeasuredConnectionSpeed.value = true;
                const wrapper = await mountPlayer();

                connectionSpeed.value = 8;
                await nextTick();

                expect(stub(wrapper).props("source").bandwidthEstimate).toBe(2_500_000);
            });
        });

        it("starts on the sound alone when asked, so no video is fetched", async () => {
            const wrapper = await mountPlayer({}, { startAudio: true });

            expect(stub(wrapper).props("source").startAngleId).toBe("__audio__");
        });

        it("starts on the video otherwise", async () => {
            const wrapper = await mountPlayer();

            expect(stub(wrapper).props("source").startAngleId).toBeUndefined();
        });

        it("reads the start for the content it plays, so a later change does not reload it", async () => {
            const wrapper = await mountPlayer({}, { startAudio: true });
            await wrapper.setProps({ startAudio: false });

            expect(stub(wrapper).props("source").startAngleId).toBe("__audio__");
        });

        it("plays once loaded, and goes full-screen for a video when the player shows it only there", async () => {
            const wrapper = await mountPlayer({}, { autoplay: true, fullscreenOnPlay: true });
            stub(wrapper).vm.$emit("loadedmetadata");

            expect(playMock).toHaveBeenCalled();
            expect(enterFullscreenMock).toHaveBeenCalled();
        });

        it("does not take a video hosted by YouTube full-screen when it starts, as it would for a native player", async () => {
            const fullscreen = vi.fn(() => Promise.resolve());
            HTMLIFrameElement.prototype.requestFullscreen = fullscreen;
            youtubeAlwaysAllow.value = true;
            const wrapper = await mountPlayer(
                { video: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", parentMedia: undefined },
                { autoplay: true, fullscreenOnPlay: true },
            );
            const embed = wrapper.findComponent({ name: "YouTubeWrapper" });
            expect(embed.find("iframe").exists()).toBe(true);

            embed.vm.$emit("loadedmetadata");
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(fullscreen).not.toHaveBeenCalled();
            youtubeAlwaysAllow.value = false;
        });

        it("stays out of full-screen when it starts on the sound", async () => {
            const wrapper = await mountPlayer(
                {},
                { autoplay: true, fullscreenOnPlay: true, startAudio: true },
            );
            stub(wrapper).vm.$emit("loadedmetadata");

            expect(playMock).toHaveBeenCalled();
            expect(enterFullscreenMock).not.toHaveBeenCalled();
        });
    });

    describe("the decryption key", () => {
        const KEY_HEX = "000102030405060708090a0b0c0d0e0f";

        it("is fetched and handed to the player when the media is encrypted", async () => {
            fetchHlsKeyMock.mockResolvedValue(KEY_HEX);

            const wrapper = await mountPlayer({
                parentMedia: { hlsUrl: RELATIVE, hlsKey_id: "sidecar-1" },
            });

            await waitForExpect(() => expect(stub(wrapper).props("source").keyHex).toBe(KEY_HEX));
            expect(fetchHlsKeyMock).toHaveBeenCalledWith(mockEnglishContentDto.parentId);
        });

        it("is in hand before the player is given the source, so the stream loads once", async () => {
            // Handing over the URL first and the key a tick later makes the player
            // load, fail on the key, and load again.
            let resolveKey!: (key: string) => void;
            fetchHlsKeyMock.mockImplementationOnce(
                () => new Promise<string>((resolve) => (resolveKey = resolve)),
            );

            const wrapper = await mountPlayer({
                parentMedia: { hlsUrl: RELATIVE, hlsKey_id: "sidecar-1" },
            });
            expect(stub(wrapper).exists()).toBe(false);

            resolveKey(KEY_HEX);
            await waitForExpect(() => expect(stub(wrapper).props("source").keyHex).toBe(KEY_HEX));
        });

        it("is not asked for when the media is not encrypted", async () => {
            // Unencrypted is the common case; a request per video would be waste.
            await mountPlayer();

            expect(fetchHlsKeyMock).not.toHaveBeenCalled();
        });

        it("still renders a player when the key request throws", async () => {
            // `crypto.subtle` is undefined outside a secure context, so this is what
            // LAN testing on http hits. Leaving the key unresolved shows only a poster.
            fetchHlsKeyMock.mockRejectedValue(new Error("Web Crypto is unavailable"));

            const wrapper = await mountPlayer({
                parentMedia: { hlsUrl: RELATIVE, hlsKey_id: "sidecar-1" },
            });

            expect(stub(wrapper).exists()).toBe(true);
            expect(stub(wrapper).props("source").masterUrl).toBe(ABSOLUTE);
        });

        it("asks for a key it could not get again once the network is back", async () => {
            fetchHlsKeyMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
            const wrapper = await mountPlayer({
                parentMedia: { hlsUrl: RELATIVE, hlsKey_id: "sidecar-1" },
            });
            expect(stub(wrapper).props("source").keyHex).toBeUndefined();

            fetchHlsKeyMock.mockResolvedValueOnce(KEY_HEX);
            window.dispatchEvent(new Event("online"));

            await waitForExpect(() => expect(stub(wrapper).props("source").keyHex).toBe(KEY_HEX));
        });

        it("still plays when the key cannot be had", async () => {
            // "Not encrypted" and "not yours to have" are the same answer here:
            // play what the playlists give, and let playback fail if it must.
            fetchHlsKeyMock.mockResolvedValue(undefined);

            const wrapper = await mountPlayer({
                parentMedia: { hlsUrl: RELATIVE, hlsKey_id: "sidecar-1" },
            });

            expect(stub(wrapper).props("source").masterUrl).toBe(ABSOLUTE);
            expect(stub(wrapper).props("source").keyHex).toBeUndefined();
        });
    });

    describe("resume position", () => {
        it("saves the position once past the resume threshold", async () => {
            const wrapper = await mountPlayer();
            stub(wrapper).vm.$emit("loadedmetadata");

            stub(wrapper).vm.$emit("timeupdate", 90, 600);

            // The stored URL, not the resolved one: ContentTile reads progress under
            // exactly this and never resolves a bucket.
            expect(setMediaProgressMock).toHaveBeenCalledWith(
                RELATIVE,
                mockEnglishContentDto._id,
                90,
                600,
            );
        });

        it("saves at most every ten seconds of playback, not on every timeupdate", async () => {
            const wrapper = await mountPlayer();
            stub(wrapper).vm.$emit("loadedmetadata");

            for (let tick = 0; tick < 60; tick++) {
                stub(wrapper).vm.$emit("timeupdate", 60 + tick * 0.25, 600);
            }

            // 60 s, then 70 s: fifteen seconds of ticks.
            expect(setMediaProgressMock).toHaveBeenCalledTimes(2);
            expect(setMediaProgressMock).toHaveBeenLastCalledWith(
                RELATIVE,
                mockEnglishContentDto._id,
                70,
                600,
            );
        });

        it("saves the latest position when the player goes away", async () => {
            const wrapper = await mountPlayer();
            stub(wrapper).vm.$emit("loadedmetadata");
            stub(wrapper).vm.$emit("timeupdate", 90, 600);
            stub(wrapper).vm.$emit("timeupdate", 93.5, 600);

            wrapper.unmount();

            expect(setMediaProgressMock).toHaveBeenLastCalledWith(
                RELATIVE,
                mockEnglishContentDto._id,
                93.5,
                600,
            );
        });

        it("does not save the previous video's position before this one has loaded", async () => {
            const wrapper = await mountPlayer();

            stub(wrapper).vm.$emit("timeupdate", 1031, 5509);

            expect(setMediaProgressMock).not.toHaveBeenCalled();
        });

        it("does not save a position too early to be worth resuming", async () => {
            const wrapper = await mountPlayer();

            stub(wrapper).vm.$emit("timeupdate", 42, 600);

            expect(setMediaProgressMock).not.toHaveBeenCalled();
        });

        it("does not save a position in a live stream", async () => {
            const wrapper = await mountPlayer();

            stub(wrapper).vm.$emit("timeupdate", 90, Infinity);

            expect(setMediaProgressMock).not.toHaveBeenCalled();
        });

        it("loads from a saved position slightly behind where the viewer left, rather than seeking there", async () => {
            getMediaProgressMock.mockReturnValue(300);
            const wrapper = await mountPlayer();

            stub(wrapper).vm.$emit("loadedmetadata");

            expect(stub(wrapper).props("source")).toMatchObject({ startPosition: 270 });
            expect(seekMock).not.toHaveBeenCalled();
        });

        it("starts a finished media over instead of resuming it", async () => {
            getMediaProgressMock.mockReturnValue(590);
            isMediaFinishedMock.mockReturnValue(true);
            const wrapper = await mountPlayer();

            stub(wrapper).vm.$emit("loadedmetadata");

            expect(seekMock).not.toHaveBeenCalled();
        });

        it("does not record media that ends before the resume threshold", async () => {
            const wrapper = await mountPlayer();
            stub(wrapper).vm.$emit("loadedmetadata");
            stub(wrapper).vm.$emit("timeupdate", 20, 30);

            stub(wrapper).vm.$emit("ended");

            expect(setMediaProgressMock).not.toHaveBeenCalled();
        });

        it("starts and restores the position on the first load only, not on a switch of mode", async () => {
            getMediaProgressMock.mockReturnValue(300);
            const wrapper = await mountPlayer({}, { autoplay: true });
            stub(wrapper).vm.$emit("loadedmetadata");
            expect(playMock).toHaveBeenCalledTimes(1);
            expect(stub(wrapper).props("source")).toMatchObject({ startPosition: 270 });

            // Audio to video, or back: the player loads again, and a paused video stays paused.
            stub(wrapper).vm.$emit("loadedmetadata");
            stub(wrapper).vm.$emit("loadedmetadata");
            expect(playMock).toHaveBeenCalledTimes(1);
            expect(seekMock).not.toHaveBeenCalled();
        });

        it("does not seek for a position not worth resuming", async () => {
            getMediaProgressMock.mockReturnValue(30);
            const wrapper = await mountPlayer();

            stub(wrapper).vm.$emit("loadedmetadata");

            expect(seekMock).not.toHaveBeenCalled();
        });
    });

    describe("the build target's player", () => {
        /** A player that takes lock-screen metadata, as the packaged app's does. */
        const NativeStub = defineComponent({
            name: "NativeStub",
            props: {
                source: { type: Object, required: true },
                preferredLanguage: { type: String, default: undefined },
                controls: { type: Object, default: undefined },
                nowPlaying: { type: Object, default: undefined },
                upNext: { type: Array, default: undefined },
            },
            emits: ["loadedmetadata", "timeupdate", "ended"],
            setup(_props, { expose }) {
                expose({
                    seek: seekMock,
                    play: playMock,
                    pause: pauseMock,
                    enterFullscreen: enterFullscreenMock,
                    exitFullscreen: exitFullscreenMock,
                });
                return () => h("div", { class: "native-stub" }, [h("video")]);
            },
        });

        async function mountWithService(acceptsNowPlaying: boolean) {
            const wrapper = mount(MediaPlayerWrapper, {
                props: { content: content(), language: "en" },
                global: {
                    stubs: { LImage: true },
                    provide: {
                        [VideoPlayerKey as symbol]: { component: NativeStub, acceptsNowPlaying },
                    },
                },
            });
            await new Promise((resolve) => setTimeout(resolve, 0));
            return wrapper;
        }

        describe("the chapters and up next panel", () => {
            const items = [{ id: "n1", title: "Day 2", section: "Next in series" }];

            it("is handed to the browser's player, which draws it itself", async () => {
                const wrapper = await mountPlayer({}, { upNext: items });
                expect(stub(wrapper).props("upNext")).toEqual(items);
            });

            it("passes on a pick from the panel", async () => {
                const wrapper = await mountPlayer({}, { upNext: items });
                stub(wrapper).vm.$emit("upnextselect", "n1");
                expect(wrapper.emitted("upnextselect")).toEqual([["n1"]]);
            });

            it("is not handed to a player that has no panel, where it would show as a stray attribute", async () => {
                const wrapper = mount(MediaPlayerWrapper, {
                    props: { content: content(), language: "en", upNext: items },
                    global: {
                        stubs: { LImage: true },
                        provide: {
                            [VideoPlayerKey as symbol]: {
                                component: NativeStub,
                                acceptsNowPlaying: false,
                            },
                        },
                    },
                });
                await new Promise((resolve) => setTimeout(resolve, 0));
                expect(wrapper.find(".native-stub").attributes("upnext")).toBeUndefined();
                expect(wrapper.findComponent(NativeStub).props("upNext" as never)).toBeUndefined();
            });

            it("is handed to a player that says it has one", async () => {
                const wrapper = mount(MediaPlayerWrapper, {
                    props: { content: content(), language: "en", upNext: items },
                    global: {
                        stubs: { LImage: true },
                        provide: {
                            [VideoPlayerKey as symbol]: {
                                component: NativeStub,
                                acceptsNowPlaying: false,
                                acceptsBrowse: true,
                            },
                        },
                    },
                });
                await new Promise((resolve) => setTimeout(resolve, 0));
                expect(wrapper.findComponent(NativeStub).props("upNext" as never)).toEqual(items);
            });
        });

        it("renders the provided player in place of the browser's", async () => {
            const wrapper = await mountWithService(true);

            expect(wrapper.findComponent(NativeStub).exists()).toBe(true);
            expect(wrapper.findComponent({ name: "LuminaryPlayer" }).exists()).toBe(false);
            expect(wrapper.findComponent(NativeStub).props("source")).toEqual({
                masterUrl: ABSOLUTE,
                keyHex: undefined,
                maxHeightInPlace: true,
                // The viewer's language, so playback starts on the view for it.
                preferredAudioLanguages: ["en"],
                bandwidthEstimate: 1_000_000,
                sidecars: {
                    chapters: [
                        { lang: "en", url: "https://bucket.example.com/media/abc/chapters/en.vtt" },
                    ],
                    thumbnails: {
                        url: "https://bucket.example.com/media/abc/thumbnails/thumbnails.vtt",
                    },
                    waveform: { url: "https://bucket.example.com/media/abc/waveform.json" },
                },
            });
        });

        it("drives the provided player the same way: resume and finish", async () => {
            getMediaProgressMock.mockReturnValue(300);
            const wrapper = await mountWithService(true);
            const player = wrapper.findComponent(NativeStub);

            player.vm.$emit("loadedmetadata");
            player.vm.$emit("ended");

            expect(player.props("source")).toMatchObject({ startPosition: 270 });
            expect(exitFullscreenMock).toHaveBeenCalled();
        });

        it("hands a player that takes it the title, the post's image and the progress key for the lock screen", async () => {
            const wrapper = await mountWithService(true);

            expect(wrapper.findComponent(NativeStub).props("nowPlaying")).toEqual({
                title: mockEnglishContentDto.title,
                subtitle: mockEnglishContentDto.author,
                artworkUrl: shareImageUrl(content(), "https://bucket.example.com"),
                progressKey: `${mediaSourceFor(content())}|${content()._id}`,
            });
        });

        it("adds the page's stand-in picture for a post whose own image does not load", async () => {
            vi.mocked(fallbackArtworkDataUrl).mockResolvedValueOnce("data:image/jpeg;base64,AAAA");

            const wrapper = await mountWithService(true);

            expect(wrapper.findComponent(NativeStub).props("nowPlaying")).toEqual({
                title: mockEnglishContentDto.title,
                subtitle: mockEnglishContentDto.author,
                artworkUrl: shareImageUrl(content(), "https://bucket.example.com"),
                fallbackArtworkUrl: "data:image/jpeg;base64,AAAA",
                progressKey: `${mediaSourceFor(content())}|${content()._id}`,
            });
        });

        it("gives the browser's player what its full-screen audio screen names, not lock-screen metadata", async () => {
            const wrapper = await mountPlayer();

            // What it is given names the screen; the lock screen's `artworkUrl` is the native player's.
            const given = stub(wrapper).vm.$attrs.nowPlaying;
            expect(given).toMatchObject({ title: mockEnglishContentDto.title });
            expect(given).not.toHaveProperty("artworkUrl");
        });

        it("tells the browser's player the app's theme, for the full-screen audio screen", async () => {
            const wrapper = await mountPlayer();

            expect(["light", "dark"]).toContain(stub(wrapper).vm.$attrs.appearance);
        });
    });

    describe("finishing a video", () => {
        it("keeps the media as fully played and records the engagement", async () => {
            const wrapper = await mountPlayer();
            stub(wrapper).vm.$emit("loadedmetadata");
            stub(wrapper).vm.$emit("timeupdate", 90, 600);

            stub(wrapper).vm.$emit("ended");

            expect(setMediaProgressMock).toHaveBeenLastCalledWith(
                RELATIVE,
                mockEnglishContentDto._id,
                600,
                600,
            );
            expect(recordAffinityMock).toHaveBeenCalledWith(mockEnglishContentDto.parentTags, 5);
            expect(ensureUserActivityMock).toHaveBeenCalledWith({
                type: "viewed",
                parentId: mockEnglishContentDto.parentId,
            });
            expect(exitFullscreenMock).toHaveBeenCalled();
        });

        it("detects the end from the position when `ended` never arrives", async () => {
            // The normal case on YouTube, whose tech is known to drop the event.
            const wrapper = await mountPlayer();
            stub(wrapper).vm.$emit("loadedmetadata");

            stub(wrapper).vm.$emit("timeupdate", 599.5, 600);

            expect(ensureUserActivityMock).toHaveBeenCalledTimes(1);
        });

        it("counts a completion once, however it was detected", async () => {
            // Otherwise the near-end fallback fires on every tick of the last
            // second, and affinity is counted several times for one viewing.
            const wrapper = await mountPlayer();

            stub(wrapper).vm.$emit("timeupdate", 599.2, 600);
            stub(wrapper).vm.$emit("timeupdate", 599.6, 600);
            stub(wrapper).vm.$emit("ended");

            expect(recordAffinityMock).toHaveBeenCalledTimes(1);
        });

        it("arms again for the next playthrough", async () => {
            const wrapper = await mountPlayer();

            stub(wrapper).vm.$emit("ended");
            stub(wrapper).vm.$emit("loadedmetadata");
            stub(wrapper).vm.$emit("ended");

            expect(recordAffinityMock).toHaveBeenCalledTimes(2);
        });
    });

    describe("the next video", () => {
        const NEXT = [{ id: "n1", title: "Day 2" }];
        const OTHER_RELATIVE = "/media/other/master.m3u8";
        const other = () =>
            content({
                _id: "content-other",
                parentId: "post-other",
                parentMedia: { hlsUrl: OTHER_RELATIVE },
            });

        it("is handed to the browser's player", async () => {
            const wrapper = await mountPlayer({}, { nextUp: NEXT });
            expect(stub(wrapper).props("nextUp")).toEqual(NEXT);
        });

        it("is not handed to a player that does not take it", async () => {
            const NativeStub = defineComponent({
                name: "NativeStub",
                props: {
                    source: { type: Object, default: undefined },
                    nextUp: { type: Array, default: undefined },
                },
                setup: () => () => h("div", { class: "native-stub" }),
            });
            const wrapper = mount(MediaPlayerWrapper, {
                props: { content: content(), language: "en", nextUp: NEXT },
                global: {
                    stubs: { LImage: true },
                    provide: {
                        [VideoPlayerKey as symbol]: {
                            component: NativeStub,
                            acceptsNowPlaying: false,
                            acceptsBrowse: true,
                        },
                    },
                },
            });
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(wrapper.findComponent(NativeStub).props("nextUp" as never)).toBeUndefined();
        });

        it("names its card in the app's translations", async () => {
            const wrapper = await mountPlayer({}, { nextUp: NEXT });
            const messages = stub(wrapper).props("messages") as Record<string, string>;
            expect(messages).toMatchObject({
                nextUp: "media_player.more",
                dismiss: "video_player.dismiss_next_up",
            });
        });

        it("passes on the pick, after booking the video it leaves as finished and pausing it", async () => {
            const wrapper = await mountPlayer({}, { nextUp: NEXT });
            stub(wrapper).vm.$emit("loadedmetadata");
            stub(wrapper).vm.$emit("timeupdate", 90, 600);
            stub(wrapper).vm.$emit("nextupselect", "n1");

            expect(wrapper.emitted("nextupselect")).toEqual([["n1"]]);
            expect(setMediaProgressMock).toHaveBeenLastCalledWith(
                RELATIVE,
                mockEnglishContentDto._id,
                600,
                600,
            );
            expect(ensureUserActivityMock).toHaveBeenCalledWith({
                type: "viewed",
                parentId: mockEnglishContentDto.parentId,
            });
            expect(pauseMock).toHaveBeenCalled();
        });

        it("stays in full-screen when the video ends into the next, and counts the end once", async () => {
            const wrapper = await mountPlayer({}, { nextUp: NEXT });
            stub(wrapper).vm.$emit("nextupselect", "n1");
            stub(wrapper).vm.$emit("ended");

            expect(exitFullscreenMock).not.toHaveBeenCalled();
            expect(recordAffinityMock).toHaveBeenCalledTimes(1);
        });

        it("stays in full-screen at the near-end fallback too, when a next video is offered", async () => {
            const wrapper = await mountPlayer({}, { nextUp: NEXT });
            stub(wrapper).vm.$emit("timeupdate", 599.5, 600);
            expect(exitFullscreenMock).not.toHaveBeenCalled();
        });

        it("leaves full-screen at the end when there is no next video", async () => {
            const wrapper = await mountPlayer();
            stub(wrapper).vm.$emit("ended");
            expect(exitFullscreenMock).toHaveBeenCalled();
        });

        it("leaves full-screen at the end once the card is dismissed", async () => {
            const wrapper = await mountPlayer({}, { nextUp: NEXT });
            stub(wrapper).vm.$emit("nextupdismiss");
            stub(wrapper).vm.$emit("ended");
            expect(exitFullscreenMock).toHaveBeenCalled();
        });

        describe("when the content changes", () => {
            it("does not draw the video behind the page while the previous one is still the one loaded", async () => {
                const wrapper = await mountPlayer({}, { inline: true });
                expect((wrapper.vm as any).inlineActive).toBe(true);
                let release!: () => void;
                fetchHlsKeyMock.mockReturnValue(
                    new Promise<string>((r) => (release = () => r("ab"))),
                );

                await wrapper.setProps({
                    content: content({
                        _id: "content-other",
                        parentId: "post-other",
                        parentMedia: { hlsUrl: OTHER_RELATIVE, hlsKey_id: "k" },
                    }),
                });
                expect((wrapper.vm as any).inlineActive).toBe(false);

                release();
                await new Promise((resolve) => setTimeout(resolve, 0));
                expect((wrapper.vm as any).inlineActive).toBe(true);
            });

            it("keeps the same player mounted, and holds the old source until the new key is in", async () => {
                const wrapper = await mountPlayer();
                const first = stub(wrapper).vm;
                let release!: () => void;
                fetchHlsKeyMock.mockReturnValue(
                    new Promise<string>((r) => (release = () => r("ab"))),
                );

                await wrapper.setProps({
                    content: content({
                        _id: "content-other",
                        parentId: "post-other",
                        parentMedia: { hlsUrl: OTHER_RELATIVE, hlsKey_id: "k" },
                    }),
                });
                expect(stub(wrapper).vm).toBe(first);
                expect(stub(wrapper).props("source")).toMatchObject({ masterUrl: ABSOLUTE });

                release();
                await new Promise((resolve) => setTimeout(resolve, 0));
                expect(stub(wrapper).vm).toBe(first);
                expect(stub(wrapper).props("source")).toMatchObject({
                    masterUrl: "https://bucket.example.com/media/other/master.m3u8",
                    keyHex: "ab",
                });
            });

            it("drops the player when the new content has no video", async () => {
                const wrapper = await mountPlayer();
                await wrapper.setProps({ content: content({ parentMedia: undefined }) });
                await new Promise((resolve) => setTimeout(resolve, 0));
                expect(stub(wrapper).exists()).toBe(false);
            });

            it("plays the new video on its own when asked, restoring only its own saved position", async () => {
                const wrapper = await mountPlayer({}, { autoplay: true });
                stub(wrapper).vm.$emit("loadedmetadata");
                playMock.mockClear();
                seekMock.mockClear();
                getMediaProgressMock.mockReturnValue(0);

                await wrapper.setProps({ content: other() });
                await new Promise((resolve) => setTimeout(resolve, 0));
                stub(wrapper).vm.$emit("loadedmetadata");

                expect(getMediaProgressMock).toHaveBeenLastCalledWith(
                    OTHER_RELATIVE,
                    "content-other",
                );
                expect(seekMock).not.toHaveBeenCalled();
                expect(playMock).toHaveBeenCalledTimes(1);
            });

            it("does not play the new video on its own unless asked", async () => {
                const wrapper = await mountPlayer();
                stub(wrapper).vm.$emit("loadedmetadata");
                playMock.mockClear();
                await wrapper.setProps({ content: other() });
                await new Promise((resolve) => setTimeout(resolve, 0));
                stub(wrapper).vm.$emit("loadedmetadata");
                expect(playMock).not.toHaveBeenCalled();
            });

            it("does not book the old video's playback to the new one while it loads", async () => {
                const wrapper = await mountPlayer();
                let release!: () => void;
                fetchHlsKeyMock.mockReturnValue(
                    new Promise<string>((r) => (release = () => r("ab"))),
                );
                await wrapper.setProps({
                    content: content({
                        _id: "content-other",
                        parentId: "post-other",
                        parentMedia: { hlsUrl: OTHER_RELATIVE, hlsKey_id: "k" },
                    }),
                });

                stub(wrapper).vm.$emit("timeupdate", 3540, 3600);
                stub(wrapper).vm.$emit("ended");
                expect(setMediaProgressMock).not.toHaveBeenCalled();
                expect(recordAffinityMock).not.toHaveBeenCalled();

                release();
                await new Promise((resolve) => setTimeout(resolve, 0));
            });

            it("offers the next video's card afresh and scores the new video's own end", async () => {
                const wrapper = await mountPlayer({}, { nextUp: NEXT });
                stub(wrapper).vm.$emit("nextupdismiss");
                await wrapper.setProps({ content: other() });
                await new Promise((resolve) => setTimeout(resolve, 0));
                stub(wrapper).vm.$emit("loadedmetadata");
                stub(wrapper).vm.$emit("timeupdate", 90, 600);
                stub(wrapper).vm.$emit("ended");

                expect(exitFullscreenMock).not.toHaveBeenCalled();
                expect(setMediaProgressMock).toHaveBeenLastCalledWith(
                    OTHER_RELATIVE,
                    "content-other",
                    600,
                    600,
                );
            });
        });
    });
});
