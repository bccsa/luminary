import { describe, expect, it } from "vitest";
import type { DownloadVolume } from "@/build-time/contracts/downloads/contract";
import { cardView, chapterCount, freedBytes, moveChoices, sortDownloads } from "../page";
import { makeEntry } from "./helpers";

const volume = (id: string, mounted: boolean): DownloadVolume => ({
    id,
    kind: id === "internal" ? "internal" : "card",
    label: id,
    mounted,
    totalBytes: 100,
    freeBytes: 50,
    downloadsBytes: 0,
    reclaimable: { orphans: 0, staging: 0, unreferenced: 0, expired: 0 },
});
const volumes = [volume("internal", true), volume("card-1", false)];

describe("sortDownloads", () => {
    const small = makeEntry({
        downloadId: "small",
        createdAt: 3,
        item: { state: "done", bytes: 1 },
    });
    const big = makeEntry({
        downloadId: "big",
        createdAt: 1,
        units: [{ unitId: "u0", state: "pending", bytes: 5000 }],
    });
    const mid = makeEntry({ downloadId: "mid", createdAt: 2 });

    it("orders by newest, oldest or largest planned size", () => {
        const ids = (order: "newest" | "oldest" | "largest") =>
            sortDownloads([mid, small, big], order).map((e) => e.downloadId);
        expect(ids("newest")).toEqual(["small", "mid", "big"]);
        expect(ids("oldest")).toEqual(["big", "mid", "small"]);
        expect(ids("largest")).toEqual(["big", "mid", "small"]);
    });
});

describe("freedBytes", () => {
    it("adds what each download has stored, leaving out those skipped", () => {
        const done = makeEntry({ downloadId: "a" });
        const half = makeEntry({
            downloadId: "b",
            units: [
                { unitId: "u0", state: "done", bytes: 100 },
                { unitId: "u1", state: "pending", bytes: 100 },
            ],
        });
        expect(freedBytes([done, half], new Set())).toBe(210 + 110);
        expect(freedBytes([done, half], new Set(["a"]))).toBe(110);
    });
});

describe("chapterCount", () => {
    it("counts done chapters of all, and has nothing for an item without chapters", () => {
        expect(
            chapterCount(
                makeEntry({
                    units: [
                        { unitId: "u0", state: "done", bytes: 1 },
                        { unitId: "u1", state: "pending", bytes: 1 },
                    ],
                }),
            ),
        ).toEqual({ done: 1, total: 2 });
        expect(chapterCount(makeEntry({ chapters: [] }))).toBeUndefined();
    });
});

describe("cardView", () => {
    it("offers no button for a revoked download, saying why and what restores it", () => {
        expect(cardView(makeEntry({ status: "revoked", reason: "access" }), volumes)).toEqual({
            attention: "downloads.page.attention.revoked_access",
            actions: [],
        });
    });

    it("offers no button on a card that is not inserted", () => {
        expect(cardView(makeEntry({ volumeId: "card-1" }), volumes)).toEqual({
            attention: "downloads.page.attention.card_unmounted",
            actions: [],
        });
    });

    it("asks for the key again first when it is missing", () => {
        expect(cardView(makeEntry({ key: "missing" }), volumes)).toEqual({
            attention: "downloads.page.attention.key_missing",
            actions: ["fetchKey"],
        });
    });

    it("pauses and stops a transfer, and offers mobile data while waiting for Wi-Fi", () => {
        for (const status of ["queued", "downloading"] as const) {
            const entry = makeEntry({
                status,
                units: [{ unitId: "u0", state: "pending", bytes: 1 }],
            });
            expect(cardView(entry, volumes)).toEqual({
                attention: null,
                actions: ["pause", "cancel"],
            });
        }
        const metered = makeEntry({
            status: "waiting",
            reason: "metered",
            units: [{ unitId: "u0", state: "pending", bytes: 1 }],
        });
        expect(cardView(metered, volumes)).toEqual({
            attention: "downloads.page.attention.metered",
            neutral: true,
            actions: ["useMobileData", "pause", "cancel"],
        });
    });

    it("shows a refreshing download as downloaded, with no resume of any kind", () => {
        const refreshing = makeEntry({ status: "waiting", reason: "metered" });
        expect(cardView(refreshing, volumes)).toEqual({
            attention: null,
            actions: [],
        });
    });

    it("resumes a paused download, saying why when the viewer did not pause it", () => {
        const pending = [{ unitId: "u0", state: "pending" as const, bytes: 1 }];
        const paused = (reason: "user" | "no-space" | "interrupted") =>
            cardView(makeEntry({ status: "paused", reason, units: pending }), volumes);
        expect(paused("user")).toEqual({
            attention: null,
            actions: ["resume", "cancel"],
        });
        expect(paused("no-space").attention).toBe("downloads.page.attention.no_space");
        expect(paused("interrupted").attention).toBe("downloads.page.attention.interrupted");
    });

    it("retries a failed download, saying why by its reason", () => {
        const failed = (reason: "source-changed" | "source-gone" | "integrity" | "http" | null) =>
            cardView(makeEntry({ status: "failed", reason }), volumes);
        expect(failed("http").actions).toEqual(["retry", "cancel"]);
        expect(failed("source-changed").attention).toBe("downloads.page.attention.source_changed");
        expect(failed("source-gone").attention).toBe("downloads.page.attention.source_gone");
        expect(failed("integrity").attention).toBe("downloads.page.attention.integrity");
        expect(failed("http").attention).toBe("downloads.page.attention.http");
        expect(failed(null).attention).toBe("downloads.page.attention.failed");
    });
});

describe("moveChoices", () => {
    const storage = (cardFree: number, cardMounted = true) => ({
        volumes: [
            { ...volume("internal", true), freeBytes: 10_000 },
            { ...volume("card-1", cardMounted), freeBytes: cardFree },
        ],
        reserveBytes: 100,
        preferredVolumeId: "internal",
    });
    // makeEntry's default stores 210 bytes.
    const onPhone = makeEntry({ downloadId: "phone" });
    const onCard = makeEntry({ downloadId: "card", volumeId: "card-1" });

    it("offers every mounted volume with the selected downloads that would move there", () => {
        const [phone, card] = moveChoices([onPhone, onCard], storage(1_000));
        expect(phone).toMatchObject({
            volumeId: "internal",
            downloadIds: ["card"],
            bytes: 210,
            fits: true,
        });
        expect(card).toMatchObject({
            volumeId: "card-1",
            downloadIds: ["phone"],
            bytes: 210,
            fits: true,
        });
    });

    it("counts the reserve, and a place with nothing to take does not fit", () => {
        const [phone, card] = moveChoices([onPhone], storage(300));
        expect(phone).toMatchObject({ downloadIds: [], fits: false });
        expect(card).toMatchObject({ downloadIds: ["phone"], fits: false });
        expect(moveChoices([onPhone], storage(310))[1].fits).toBe(true);
    });

    it("leaves out revoked downloads and ones moving already", () => {
        const revoked = makeEntry({ downloadId: "r", status: "revoked", reason: "access" });
        const going = makeEntry({
            downloadId: "m",
            move: { volumeId: "card-1", phase: "waiting" },
        });
        expect(moveChoices([revoked, going], storage(1_000))[1].downloadIds).toEqual([]);
    });

    it("offers nothing with one volume mounted", () => {
        expect(moveChoices([onPhone, onCard], storage(1_000, false))).toEqual([]);
        expect(moveChoices([onPhone], null)).toEqual([]);
    });
});
