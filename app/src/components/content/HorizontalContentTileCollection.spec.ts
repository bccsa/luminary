import { describe, it, expect, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { defineComponent, h, KeepAlive } from "vue";
import HorizontalContentTileCollection from "./HorizontalContentTileCollection.vue";
import { mockEnglishContentDto, mockLanguageDtoEng } from "@/tests/mockdata";
import waitForExpect from "wait-for-expect";
import { db } from "luminary-shared";
import { DateTime } from "luxon";
import ContentTile from "./ContentTile.vue";

vi.mock("vue-router");

const loadMoreCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock("@vueuse/core", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@vueuse/core")>();
    return {
        ...actual,
        useInfiniteScroll: ((el, onLoadMore, options) =>
            actual.useInfiniteScroll(
                el,
                (state) => {
                    loadMoreCalls.count++;
                    return onLoadMore(state);
                },
                options,
            )) as typeof actual.useInfiniteScroll,
    };
});

vi.mock("vue-i18n", () => ({
    useI18n: () => ({
        t: (key: string) => mockLanguageDtoEng.translations[key] || key,
    }),
}));

describe("HorizontalContentTileCollection", () => {
    it("renders nothing when there are no docs", () => {
        const wrapper = mount(HorizontalContentTileCollection, {
            props: {
                contentDocs: [],
                title: "Empty section",
            },
        });

        expect(wrapper.find(".select-none").exists()).toBe(false);
        expect(wrapper.text()).not.toContain("Empty section");
    });

    it("displays a content tile", async () => {
        const wrapper = mount(HorizontalContentTileCollection, {
            props: {
                contentDocs: [mockEnglishContentDto],
            },
        });

        const tile = wrapper.findComponent(ContentTile);

        expect(tile.props().content).toStrictEqual(mockEnglishContentDto);
    });

    it("applies vertical tile computed properties when parentUseVerticalTileLayout is true", async () => {
        const contentWithVerticalTile = {
            ...mockEnglishContentDto,
            parentUseVerticalTileLayout: true,
        };

        const wrapper = mount(HorizontalContentTileCollection, {
            props: {
                contentDocs: [contentWithVerticalTile],
                aspectRatio: "video",
                imageSize: "thumbnail",
                contentTitlePosition: "bottom",
                useVerticalTileLayout: true,
            },
        });

        const tile = wrapper.findComponent(ContentTile);

        // Verify that computed properties override defaults when parentUseVerticalTileLayout is true
        // expect(tile.props().aspectRatio).toBe("portrait");
        // expect(tile.props().imageSize).toBe("thumbnailCompact");
        expect(tile.props().titlePosition).toBe("overlay");
    });

    it("uses default computed properties when parentUseVerticalTileLayout is false", async () => {
        const contentWithoutVerticalTile = {
            ...mockEnglishContentDto,
            parentUseVerticalTileLayout: false,
        };

        const wrapper = mount(HorizontalContentTileCollection, {
            props: {
                contentDocs: [contentWithoutVerticalTile],
                aspectRatio: "video",
                imageSize: "thumbnail",
                contentTitlePosition: "bottom",
            },
        });

        const tile = wrapper.findComponent(ContentTile);

        // Verify that props use defaults when parentUseVerticalTileLayout is false
        expect(tile.props().aspectRatio).toBe("video");
        expect(tile.props().imageSize).toBe("thumbnail");
        expect(tile.props().titlePosition).toBe("bottom");
    });

    it("uses default computed properties when parentUseVerticalTileLayout is undefined", async () => {
        const contentWithUndefinedVerticalTile = {
            ...mockEnglishContentDto,
            parentUseVerticalTileLayout: undefined,
        };

        const wrapper = mount(HorizontalContentTileCollection, {
            props: {
                contentDocs: [contentWithUndefinedVerticalTile],
                aspectRatio: "classic",
                imageSize: "thumbnailFeatured",
                contentTitlePosition: "center",
            },
        });

        const tile = wrapper.findComponent(ContentTile);

        // Verify defaults when field is undefined
        expect(tile.props().aspectRatio).toBe("classic");
        expect(tile.props().imageSize).toBe("thumbnailFeatured");
        expect(tile.props().titlePosition).toBe("center");
    });

    it("displays the passed title and the summary", async () => {
        const wrapper = mount(HorizontalContentTileCollection, {
            props: {
                contentDocs: [mockEnglishContentDto],
                title: "test title",
                summary: "test summary",
            },
        });

        await waitForExpect(() => {
            expect(wrapper.text()).toContain("test title");
            expect(wrapper.text()).toContain("test summary");
        });
    });

    it("displays the publish date by default", async () => {
        const wrapper = mount(HorizontalContentTileCollection, {
            props: {
                contentDocs: [mockEnglishContentDto],
            },
        });

        expect(wrapper.text()).toContain(
            mockEnglishContentDto.publishDate
                ? db
                      .toDateTime(mockEnglishContentDto.publishDate!)
                      .toLocaleString(DateTime.DATETIME_MED)
                : "",
        );
    });

    it("does not display the publish date if the prop is set to false", async () => {
        const wrapper = mount(HorizontalContentTileCollection, {
            props: {
                contentDocs: [mockEnglishContentDto],
                showPublishDate: false,
            },
        });

        expect(wrapper.text()).not.toContain(
            mockEnglishContentDto.publishDate
                ? db
                      .toDateTime(mockEnglishContentDto.publishDate!)
                      .toLocaleString(DateTime.DATETIME_MED)
                : "",
        );
    });

    it("renders left and right spin buttons", () => {
        const wrapper = mount(HorizontalContentTileCollection, {
            props: {
                contentDocs: [mockEnglishContentDto],
            },
        });

        // Spin button containers should exist
        expect(wrapper.findAll(".group.absolute").length).toBeGreaterThanOrEqual(2);
    });

    it("renders only first batch of content via infinite scroll", () => {
        // Create more than 10 content docs
        const manyDocs = Array.from({ length: 15 }, (_, i) => ({
            ...mockEnglishContentDto,
            _id: `content-${i}`,
        }));

        const wrapper = mount(HorizontalContentTileCollection, {
            props: {
                contentDocs: manyDocs,
            },
        });

        const tiles = wrapper.findAllComponents(ContentTile);
        expect(tiles.length).toBe(10); // Initial batch is 10
    });

    it("renders title and summary when provided", () => {
        const wrapper = mount(HorizontalContentTileCollection, {
            props: {
                contentDocs: [mockEnglishContentDto],
                title: "My Section",
                summary: "Section description",
            },
        });

        expect(wrapper.find("h2").text()).toContain("My Section");
        expect(wrapper.find("h2").text()).toContain("Section description");
    });

    it("does not render title when not provided", () => {
        const wrapper = mount(HorizontalContentTileCollection, {
            props: {
                contentDocs: [mockEnglishContentDto],
            },
        });

        expect(wrapper.find("h2").exists()).toBe(false);
    });

    it("smoothly scrolls left by most of the visible row when the left arrow is clicked", async () => {
        const wrapper = mount(HorizontalContentTileCollection, {
            props: { contentDocs: [mockEnglishContentDto] },
        });

        const scrollElement = wrapper.find(".overflow-x-scroll");
        const scrollBy = vi.fn();
        Object.defineProperty(scrollElement.element, "clientWidth", {
            value: 500,
            configurable: true,
        });
        Object.defineProperty(scrollElement.element, "scrollBy", {
            value: scrollBy,
            configurable: true,
        });

        // Click the left arrow container
        const leftArrowContainer = wrapper.findAll(".group.absolute")[0];
        await leftArrowContainer.trigger("click");

        expect(scrollBy).toHaveBeenCalledWith({ left: -400, behavior: "smooth" });
    });

    it("smoothly scrolls right by most of the visible row when the right arrow is clicked", async () => {
        const wrapper = mount(HorizontalContentTileCollection, {
            props: { contentDocs: [mockEnglishContentDto] },
        });

        const scrollElement = wrapper.find(".overflow-x-scroll");
        const scrollBy = vi.fn();
        Object.defineProperty(scrollElement.element, "clientWidth", {
            value: 500,
            configurable: true,
        });
        Object.defineProperty(scrollElement.element, "scrollBy", {
            value: scrollBy,
            configurable: true,
        });

        const rightArrowContainer = wrapper.findAll(".group.absolute")[1];
        await rightArrowContainer.trigger("click");

        expect(scrollBy).toHaveBeenCalledWith({ left: 400, behavior: "smooth" });
    });

    it("shows right spin button when content overflows", async () => {
        const wrapper = mount(HorizontalContentTileCollection, {
            props: { contentDocs: [mockEnglishContentDto] },
        });

        const scrollElement = wrapper.find(".overflow-x-scroll");

        // Mock scroll dimensions to simulate overflow
        Object.defineProperty(scrollElement.element, "scrollWidth", {
            value: 1000,
            configurable: true,
        });
        Object.defineProperty(scrollElement.element, "clientWidth", {
            value: 500,
            configurable: true,
        });
        Object.defineProperty(scrollElement.element, "scrollLeft", {
            value: 0,
            writable: true,
            configurable: true,
        });

        // Mock portrait mode to false (desktop)
        vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: false }));

        await scrollElement.trigger("scroll");
        await wrapper.vm.$nextTick();

        // Right arrow icon should now be visible (showRightSpin = true since scrollRight > 20)
        // The icon renders as an SVG inside the right arrow container
        const rightContainer = wrapper.findAll(".group.absolute")[1];
        expect(rightContainer.find("svg").exists()).toBe(true);
    });

    it("hides spin buttons in portrait mode", async () => {
        const wrapper = mount(HorizontalContentTileCollection, {
            props: { contentDocs: [mockEnglishContentDto] },
        });

        const scrollElement = wrapper.find(".overflow-x-scroll");

        Object.defineProperty(scrollElement.element, "scrollWidth", {
            value: 1000,
            configurable: true,
        });
        Object.defineProperty(scrollElement.element, "clientWidth", {
            value: 500,
            configurable: true,
        });
        Object.defineProperty(scrollElement.element, "scrollLeft", {
            value: 100,
            writable: true,
            configurable: true,
        });

        // Mock portrait mode
        vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: true }));

        await scrollElement.trigger("scroll");
        await wrapper.vm.$nextTick();

        // Both spin buttons should be hidden in portrait mode
        // The ArrowLeftCircleIcon and ArrowRightCircleIcon use v-if, so they won't be in the DOM
        expect(wrapper.find(".mt-7.h-10.w-10").exists()).toBe(false);
    });

    it("restores its horizontal position when a kept-alive page comes back", async () => {
        const Page = defineComponent({
            props: { active: Boolean },
            setup: (props) => () =>
                h(KeepAlive, null, {
                    default: () =>
                        props.active
                            ? h(HorizontalContentTileCollection, {
                                  contentDocs: [mockEnglishContentDto],
                              })
                            : null,
                }),
        });
        const wrapper = mount(Page, { props: { active: true }, attachTo: document.body });
        const scrollElement = wrapper.find(".overflow-x-scroll");

        scrollElement.element.scrollLeft = 300;
        await scrollElement.trigger("scroll");
        await wrapper.setProps({ active: false });
        // jsdom keeps scrollLeft on detached elements, browsers reset it
        scrollElement.element.scrollLeft = 0;
        await wrapper.setProps({ active: true });

        expect(wrapper.find(".overflow-x-scroll").element.scrollLeft).toBe(300);
        wrapper.unmount();
    });

    it("stops loading more tiles once every doc is shown", async () => {
        // A visible row whose tiles all fit used to load another batch every 100 ms, forever
        vi.useFakeTimers();
        vi.stubGlobal(
            "IntersectionObserver",
            class {
                constructor(private cb: IntersectionObserverCallback) {}
                observe(target: Element) {
                    this.cb(
                        [{ target, isIntersecting: true, time: 0 } as IntersectionObserverEntry],
                        this as unknown as IntersectionObserver,
                    );
                }
                unobserve() {}
                disconnect() {}
            },
        );
        loadMoreCalls.count = 0;

        const wrapper = mount(HorizontalContentTileCollection, {
            props: { contentDocs: [mockEnglishContentDto] },
        });
        await vi.advanceTimersByTimeAsync(2000);

        expect(loadMoreCalls.count).toBe(0);

        wrapper.unmount();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });
});
