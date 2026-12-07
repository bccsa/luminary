<script setup lang="ts">
import type { CSSProperties } from "vue";
import { spanAhead, type LyricCue, type LyricSpan } from "../ui/lyrics";

/**
 * A lyric's words with the look its WebVTT markup gives them: italics, bold, underline, colour, ruby and language.
 * Given the time, words after an inline timestamp it has not reached are dimmer, as they are still to be sung.
 */
defineProps<{
    line: LyricCue;
    time?: number;
}>();

function styleOf(span: LyricSpan): CSSProperties {
    return {
        fontStyle: span.italic ? "italic" : undefined,
        fontWeight: span.bold ? "bolder" : undefined,
        textDecoration: span.underline ? "underline" : undefined,
        color: span.color,
        backgroundColor: span.background,
    };
}
</script>

<template>
    <template v-if="line.spans?.length">
        <template v-for="(span, i) in line.spans" :key="i">
            <ruby
                v-if="span.ruby"
                :lang="span.lang"
                :style="styleOf(span)"
                :class="{ 'lmpl-lyric-ahead': spanAhead(span, time) }"
                >{{ span.text }}<rt>{{ span.ruby }}</rt></ruby
            >
            <span
                v-else
                :lang="span.lang"
                :style="styleOf(span)"
                :class="{ 'lmpl-lyric-ahead': spanAhead(span, time) }"
                >{{ span.text }}</span
            >
        </template>
    </template>
    <template v-else>{{ line.text }}</template>
</template>
