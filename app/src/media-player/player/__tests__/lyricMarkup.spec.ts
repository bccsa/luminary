import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import AudioFullscreen from "../components/AudioFullscreen.vue";
import LyricWords from "../components/LyricWords.vue";
import NowPlayingLyrics from "../components/NowPlayingLyrics.vue";
import { DEFAULT_MESSAGES } from "../messages";
import { cuesToLyrics, speakerAbove } from "../ui/lyrics";

const lines = cuesToLyrics([
    { startTime: 10, endTime: 12, text: "<v Bjørn Nilsen>No, he came back." },
    { startTime: 12, endTime: 14, text: "&lt;v Bjørn Nilsen&gt;He did." },
    { startTime: 14, endTime: 16, text: "<v Ann>Did he <i>really</i>?" },
    { startTime: 16, endTime: 18, text: "Amen." },
    { startTime: 18, endTime: 20, text: "<v Ann>Yes." },
]);

describe("lyric markup", () => {
    it("names a speaker over the first of their lines only", () => {
        expect(lines.map((_, i) => speakerAbove(lines, i))).toEqual([
            "Bjørn Nilsen",
            undefined,
            "Ann",
            undefined,
            "Ann",
        ]);
    });

    it("shows the speaker above the line in the list, outside the rows the list follows", () => {
        const wrapper = mount(NowPlayingLyrics, {
            props: { lines, currentTime: 11, label: "Lyrics" },
        });
        const labels = wrapper.findAll("[data-test='afsLyricSpeaker']");
        expect(labels.map((label) => label.text())).toEqual(["Bjørn Nilsen", "Ann", "Ann"]);
        const rows = wrapper.findAll("[data-lyric]");
        expect(rows).toHaveLength(5);
        expect(rows.map((row) => row.text())).toEqual([
            "No, he came back.",
            "He did.",
            "Did he really?",
            "Amen.",
            "Yes.",
        ]);
        expect(rows[0]!.find("[data-test='afsLyricSpeaker']").exists()).toBe(false);
    });

    it("renders italics, bold, underline, colour, language and ruby", () => {
        const [line] = cuesToLyrics([
            {
                startTime: 0,
                endTime: 1,
                text: "<i>a</i><b>b</b><u>c</u><c.yellow.bg_blue>d</c><lang nb>e</lang><ruby>漢<rt>kan</rt></ruby>",
            },
        ]);
        const wrapper = mount(LyricWords, { props: { line: line! } });
        const spans = wrapper.findAll("span");
        expect(spans[0]!.attributes("style")).toContain("font-style: italic");
        expect(spans[1]!.attributes("style")).toContain("font-weight: bolder");
        expect(spans[2]!.attributes("style")).toContain("text-decoration: underline");
        expect(spans[3]!.attributes("style")).toContain("color: rgb(255, 255, 0)");
        expect(spans[3]!.attributes("style")).toContain("background-color: rgb(0, 0, 255)");
        expect(spans[4]!.attributes("lang")).toBe("nb");
        expect(wrapper.find("ruby").text()).toBe("漢kan");
        expect(wrapper.find("ruby rt").text()).toBe("kan");
    });

    it("dims the words the clock has not reached on the lit line only", () => {
        const timed = cuesToLyrics([
            { startTime: 10, endTime: 14, text: "Never <00:00:11.000>gonna <00:00:12.000>give" },
            { startTime: 14, endTime: 16, text: "you <00:00:15.000>up" },
        ]);
        const wrapper = mount(NowPlayingLyrics, {
            props: { lines: timed, currentTime: 11.5, label: "Lyrics" },
        });
        const rows = wrapper.findAll("[data-lyric]");
        expect(rows[0]!.findAll(".lmpl-lyric-ahead").map((span) => span.text())).toEqual(["give"]);
        expect(rows[1]!.findAll(".lmpl-lyric-ahead")).toHaveLength(0);
    });

    it("shows the speaker over the line on the cover whenever it has one", async () => {
        const wrapper = mount(AudioFullscreen, {
            props: {
                title: "Youth meeting",
                artwork: { src: "https://cdn.example.com/cover.jpg" },
                appearance: "dark",
                chapters: [],
                currentTime: 13,
                duration: 480,
                playing: true,
                chapterIndex: -1,
                playbackRate: 1,
                audioTracks: [{ id: "en", label: "English" }],
                activeAudioTrackId: "en",
                sleepTimer: null,
                hasBrowse: false,
                skipBackSeconds: 10,
                skipForwardSeconds: 10,
                chapterMask: "",
                messages: DEFAULT_MESSAGES,
                lyrics: lines,
                subtitleTracks: [{ id: "en", label: "English" }],
                activeSubtitleTrackId: "en",
            },
        });
        // The second line, whose speaker the list leaves unnamed, is named here.
        expect(wrapper.find("[data-test='afsCueSpeaker']").text()).toBe("Bjørn Nilsen");
        expect(wrapper.find("[data-test='afsCue']").text()).toBe("He did.");
        await wrapper.setProps({ currentTime: 17 });
        expect(wrapper.find("[data-test='afsCueSpeaker']").exists()).toBe(false);
        expect(wrapper.find("[data-test='afsCue']").text()).toBe("Amen.");
        wrapper.unmount();
    });
});
