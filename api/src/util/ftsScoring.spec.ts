import {
    FTS_BM25_B,
    FTS_BM25_K1,
    bm25Score,
    generateSearchTrigrams,
    idf,
    queryWords,
    wordMatchScore,
    wordMatchScoreOf,
    wordMatchText,
} from "./ftsScoring";
import { FTS_FIELDS, normalizeText, stripHtml } from "./ftsIndexing";

describe("ftsScoring", () => {
    describe("generateSearchTrigrams", () => {
        it("generates de-duplicated trigrams and skips words of 2 chars or less", () => {
            expect(generateSearchTrigrams("hello")).toEqual(["hel", "ell", "llo"]);
            // "hi" is skipped (<= 2 chars); duplicates across repeated words are removed
            expect(generateSearchTrigrams("hi hello hello")).toEqual(["hel", "ell", "llo"]);
        });

        it("normalizes case and diacritics", () => {
            expect(generateSearchTrigrams("HÉLLO")).toEqual(generateSearchTrigrams("hello"));
        });

        it("returns empty for blank input", () => {
            expect(generateSearchTrigrams("   ")).toEqual([]);
        });
    });

    describe("queryWords", () => {
        it("returns normalized words longer than 2 chars", () => {
            expect(queryWords("The cat sat on a mat")).toEqual(["the", "cat", "sat", "mat"]);
        });
    });

    describe("idf", () => {
        it("matches the BM25 idf formula", () => {
            // log((N - df + 0.5) / (df + 0.5) + 1)
            expect(idf(100, 10)).toBeCloseTo(Math.log((100 - 10 + 0.5) / (10 + 0.5) + 1), 6);
        });

        it("decreases as document frequency rises", () => {
            expect(idf(100, 1)).toBeGreaterThan(idf(100, 50));
        });
    });

    describe("bm25Score", () => {
        it("computes the BM25 sum over the idf map", () => {
            const tfMap = new Map([["abc", 2]]);
            const idfMap = new Map([["abc", 1.5]]);
            const dl = 10;
            const avgdl = 10;
            // 1.5 * (2 * (k1+1)) / (2 + k1 * (1 - b + b * dl/avgdl))
            const expected =
                1.5 *
                ((2 * (FTS_BM25_K1 + 1)) /
                    (2 + FTS_BM25_K1 * (1 - FTS_BM25_B + FTS_BM25_B * (dl / avgdl))));
            expect(bm25Score(tfMap, dl, idfMap, avgdl)).toBeCloseTo(expected, 6);
        });

        it("ignores trigrams the document does not contain", () => {
            const idfMap = new Map([
                ["abc", 1.5],
                ["xyz", 2.0],
            ]);
            const withMissing = bm25Score(new Map([["abc", 2]]), 10, idfMap, 10);
            const onlyPresent = bm25Score(new Map([["abc", 2]]), 10, new Map([["abc", 1.5]]), 10);
            expect(withMissing).toBeCloseTo(onlyPresent, 6);
        });

        it("guards against zero document length", () => {
            expect(() =>
                bm25Score(new Map([["abc", 1]]), 0, new Map([["abc", 1]]), 10),
            ).not.toThrow();
        });
    });

    describe("wordMatchScore", () => {
        it("weights full-word matches by field boost", () => {
            const doc = { title: "the garden", summary: "", text: "", author: "" };
            // title boost is 3.0, one matching word
            expect(wordMatchScore(["garden"], doc)).toBeCloseTo(3.0, 6);
        });

        it("strips HTML from the html field before matching", () => {
            const doc = { title: "", summary: "", text: "<p>garden</p>", author: "" };
            // text boost is 1.0
            expect(wordMatchScore(["garden"], doc)).toBeCloseTo(1.0, 6);
        });

        it("sums matches across fields", () => {
            const doc = { title: "garden", summary: "garden", text: "", author: "" };
            // title 3.0 + summary 1.5
            expect(wordMatchScore(["garden"], doc)).toBeCloseTo(4.5, 6);
        });

        it("returns 0 when there are no query words", () => {
            expect(wordMatchScore([], { title: "garden" })).toBe(0);
        });
    });

    describe("wordMatchText / wordMatchScoreOf", () => {
        /** The word-set implementation the prepared text replaced, kept here as the reference. */
        function wordSetScore(words: string[], doc: Record<string, any>): number {
            let total = 0;
            for (const field of FTS_FIELDS) {
                const value = doc[field.name];
                if (typeof value !== "string" || !value) continue;
                const docWords = new Set(
                    normalizeText(field.isHtml ? stripHtml(value) : value).split(" "),
                );
                const matches = words.filter((w) => docWords.has(w)).length;
                if (matches > 0) total += matches * (field.boost || 1.0);
            }
            return total;
        }

        const docs: Record<string, any>[] = [
            { title: "Garden Party", summary: "A garden, by the river.", text: "", author: "Ann" },
            { title: "Café crème", text: "<p>Crème <b>brûlée</b> and café</p>", author: "José" },
            { title: "gardening", summary: "gardens", text: "<p>the garden-party</p>" },
            { title: "  spaced   out\ttext\n here ", summary: 42, text: null, author: "" },
            { title: "what is love", text: "<h1>Love</h1><p>what love is, and what it is not</p>" },
        ];
        const queries = [
            "garden",
            "garden party",
            "creme cafe",
            "brulee",
            "love what",
            "what what",
            "xyz",
        ];

        it.each(queries)("scores %p like the word-set implementation", (query) => {
            const words = queryWords(query);
            for (const doc of docs) {
                expect(wordMatchScoreOf(words, wordMatchText(doc))).toBeCloseTo(
                    wordSetScore(words, doc),
                    9,
                );
            }
        });

        it("only matches whole words", () => {
            const text = wordMatchText({ title: "gardening gardens" });
            expect(wordMatchScoreOf(["garden"], text)).toBe(0);
            expect(wordMatchScoreOf(["gardens"], text)).toBeCloseTo(3.0, 6);
        });

        it("gives null for empty or non-string fields", () => {
            expect(wordMatchText({ title: "", summary: 5 })).toEqual(FTS_FIELDS.map(() => null));
        });
    });
});
