<script setup lang="ts">
import ContentTile from "@/components/content/ContentTile.vue";
import { type AspectRatio, type ImageSize } from "../images/LImageProvider.vue";
import { ArrowLeftCircleIcon, ArrowRightCircleIcon } from "@heroicons/vue/24/solid";
import { computed, onActivated, ref } from "vue";
import { useInfiniteScroll, useResizeObserver } from "@vueuse/core";
import { type ContentDto } from "luminary-shared";

type Props = {
    contentDocs: ContentDto[];
    title?: string;
    summary?: string;
    showPublishDate?: boolean;
    aspectRatio?: AspectRatio;
    imageSize?: ImageSize;
    contentTitlePosition?: "bottom" | "center" | "overlay";
    tileOverlayLabel?: string;
    showProgress?: boolean;
    useVerticalTileLayout?: boolean;
};
const props = withDefaults(defineProps<Props>(), {
    showPublishDate: true,
});

const computedAspectRatio = computed(() => {
    if (props.useVerticalTileLayout) return "portrait";
    return props.aspectRatio;
});

const computedImageSize = computed(() => {
    if (props.useVerticalTileLayout) return "thumbnailCompact";
    return props.imageSize;
});

const computedTitlePosition = computed(() => {
    if (props.useVerticalTileLayout) return "overlay";
    return props.contentTitlePosition;
});

const spinByVisibleWidth = (direction: 1 | -1) => {
    if (!scrollElement.value) return;

    scrollElement.value.scrollBy({
        left: scrollElement.value.clientWidth * 0.8 * direction,
        behavior: "smooth",
    });
};

const spinLeft = () => {
    spinByVisibleWidth(-1);
};
const spinRight = () => {
    spinByVisibleWidth(1);
};

const showLeftSpin = ref(false);
const showRightSpin = ref(false);

const scrollElement = ref<HTMLElement | null>(null);
const scrollContent = ref<HTMLElement | null>(null);

const setSpinBtnVisibility = () => {
    if (scrollElement.value === null) return;

    if (scrollElement.value.scrollWidth <= scrollElement.value.clientWidth) {
        showLeftSpin.value = false;
        showRightSpin.value = false;
        return;
    }

    // Check if the browser is in portrait mode, indicating that a mobile device is being used
    if (window.matchMedia("(orientation: portrait)").matches) {
        showLeftSpin.value = false;
        showRightSpin.value = false;
        return;
    }

    const scrollRight =
        scrollElement.value.scrollWidth -
        scrollElement.value.clientWidth -
        scrollElement.value.scrollLeft;
    const scrollLeft = scrollElement.value.scrollLeft;

    if (scrollLeft > 20) showLeftSpin.value = true;
    if (scrollLeft < 5) showLeftSpin.value = false;
    if (scrollRight > 20) showRightSpin.value = true;
    if (scrollRight < 5) showRightSpin.value = false;
};

useResizeObserver(scrollContent, setSpinBtnVisibility);

// KeepAlive detaches the page's DOM, which resets the row's scrollLeft.
let lastScrollLeft = 0;

const onScroll = () => {
    if (!scrollElement.value) return;
    lastScrollLeft = scrollElement.value.scrollLeft;
    setSpinBtnVisibility();
};

onActivated(() => {
    if (scrollElement.value) scrollElement.value.scrollLeft = lastScrollLeft;
});

// TODO: We might need to set the scroll position to the maximum scroll position when pre-rendering the webpage with SSG (Static Site Generation)
const scrollPosition = ref(10);
const infiniteScrollData = computed(() => props.contentDocs.slice(0, scrollPosition.value));
useInfiniteScroll(
    scrollElement,
    () => {
        scrollPosition.value += 10;
    },
    // Without canLoadMore, a row that fits on screen loads (and forces a layout) every 100 ms forever
    {
        direction: "right",
        distance: 10,
        canLoadMore: () => scrollPosition.value < props.contentDocs.length,
    },
);
</script>

<template>
    <div v-if="contentDocs.length" class="select-none">
        <h2
            v-if="title"
            class="flex min-w-0 items-baseline gap-2 px-4 text-lg text-zinc-800 dark:text-slate-50"
        >
            <span
                class="h-4 w-1 shrink-0 self-center rounded-l-full bg-yellow-400/50"
                aria-hidden="true"
            ></span>
            <span class="truncate">{{ title }}</span>
            <span
                v-if="summary"
                class="truncate text-xs font-normal text-zinc-500 dark:text-slate-200"
            >
                {{ summary }}
            </span>
        </h2>

        <div class="relative">
            <div
                class="group absolute left-0 top-0 z-30 flex h-full cursor-pointer items-center px-6"
                @click="spinLeft()"
            >
                <ArrowLeftCircleIcon
                    v-if="showLeftSpin"
                    class="h-10 w-10 text-zinc-100 opacity-80 transition-opacity duration-200 group-hover:opacity-100 md:h-14 md:w-14"
                />
            </div>
            <div
                class="group absolute right-0 top-0 z-30 flex h-full cursor-pointer items-center px-6"
                @click="spinRight()"
            >
                <ArrowRightCircleIcon
                    v-if="showRightSpin"
                    class="h-10 w-10 text-zinc-100 opacity-80 transition-opacity duration-200 group-hover:opacity-100 md:h-14 md:w-14"
                />
            </div>

            <div
                ref="scrollElement"
                data-content-tile-scroll
                class="flex overflow-x-scroll py-2 scrollbar-hide"
                @scroll="onScroll"
            >
                <div ref="scrollContent" class="flex flex-row gap-4 px-4">
                    <ContentTile
                        v-for="content in infiniteScrollData"
                        :key="content._id"
                        v-memo="[content]"
                        :content="content"
                        :aspectRatio="computedAspectRatio"
                        :imageSize="computedImageSize"
                        :show-publish-date="showPublishDate"
                        :titlePosition="computedTitlePosition"
                        :overlayLabel="tileOverlayLabel"
                        :showProgress="showProgress"
                    />
                </div>
            </div>
        </div>
    </div>
</template>
