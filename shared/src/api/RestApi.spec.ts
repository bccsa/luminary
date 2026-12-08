import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGet = vi.fn().mockResolvedValue({ docs: [] });
const mockPost = vi.fn().mockResolvedValue({ ok: true });
const mockGetWithQueryParams = vi.fn().mockResolvedValue({ status: "connected" });
const mockGetWithStatus = vi.fn().mockResolvedValue({ status: 200, body: {} });

vi.mock("./http", () => ({
    HttpReq: vi.fn().mockImplementation(() => ({
        get: mockGet,
        post: mockPost,
        getWithQueryParams: mockGetWithQueryParams,
        getWithStatus: mockGetWithStatus,
    })),
}));

vi.mock("../util", () => ({
    useDexieLiveQuery: vi.fn().mockReturnValue({ value: [] }),
}));

vi.mock("./syncLocalChanges", () => ({
    syncLocalChanges: vi.fn(),
}));

vi.mock("../db/database", () => ({
    db: {
        localChanges: { toArray: vi.fn().mockResolvedValue([]) },
    },
}));

// We need to control the config module. Use a mutable object.
let mockConfig: any = null;

vi.mock("../config", async () => {
    return {
        get config() {
            return mockConfig;
        },
    };
});

import { getRest } from "./RestApi";

describe("RestApi", () => {
    it("uses dedicated proposal endpoints with immediate error reporting and conditional decisions", async () => {
        mockConfig = { cms: true, docsIndex: "type", apiUrl: "https://api.example.com" };
        const rest = getRest({ reset: true });
        await rest.getEditorialProposal("proposal-1");
        expect(mockGetWithQueryParams).toHaveBeenLastCalledWith(
            "editorial-proposals/proposal-1",
            { apiVersion: "0.0.0", textPage: "0", fullText: "true" },
            { throwOnError: true },
        );
        await rest.listEditorialProposals("cursor-1");
        expect(mockGetWithQueryParams).toHaveBeenLastCalledWith(
            "editorial-proposals",
            { apiVersion: "0.0.0", limit: "20", cursor: "cursor-1" },
            { throwOnError: true },
        );
        await rest.getEditorialProposal("proposal-1", 2);
        expect(mockGetWithQueryParams).toHaveBeenLastCalledWith(
            "editorial-proposals/proposal-1",
            { apiVersion: "0.0.0", textPage: "2" },
            { throwOnError: true },
        );
        await rest.reviewEditorialProposal("proposal-1", "version-1", "reject", "Needs more work");
        expect(mockPost).toHaveBeenLastCalledWith(
            "editorial-proposals/proposal-1/review",
            {
                apiVersion: "0.0.0",
                version: "version-1",
                decision: "reject",
                comment: "Needs more work",
            },
            { throwOnError: true },
        );
        await rest.reviewEditorialProposal(
            "proposal-1",
            "version-1",
            "apply",
            "Checked both articles",
            true,
        );
        expect(mockPost).toHaveBeenLastCalledWith(
            "editorial-proposals/proposal-1/review",
            {
                apiVersion: "0.0.0",
                version: "version-1",
                decision: "apply",
                comment: "Checked both articles",
                confirmSourceRemoval: true,
            },
            { throwOnError: true },
        );
    });
    beforeEach(() => {
        vi.clearAllMocks();
        mockConfig = null;
    });

    function setValidConfig() {
        mockConfig = {
            cms: false,
            docsIndex: "type",
            apiUrl: "https://api.example.com",
        };
    }

    it("throws without config", () => {
        mockConfig = null;
        expect(() => getRest({ reset: true })).toThrow("options object");
    });

    it("throws without apiUrl", () => {
        mockConfig = { apiUrl: "" };
        expect(() => getRest({ reset: true })).toThrow("API URL");
    });

    it("returns a singleton instance", () => {
        setValidConfig();
        const rest1 = getRest({ reset: true });
        const rest2 = getRest();
        expect(rest1).toBe(rest2);
    });

    it("creates new instance with reset: true", () => {
        setValidConfig();
        const rest1 = getRest({ reset: true });
        const rest2 = getRest({ reset: true });
        expect(rest1).not.toBe(rest2);
    });

    it("changeRequest delegates to http.post", async () => {
        setValidConfig();
        const rest = getRest({ reset: true });
        await rest.changeRequest({ id: 1, doc: {} });
        expect(mockPost).toHaveBeenCalledWith(
            "changerequest",
            expect.objectContaining({ apiVersion: "0.0.0" }),
        );
    });

    it("getSidecarWithStatus asks for the sidecar and keeps the status", async () => {
        setValidConfig();
        const rest = getRest({ reset: true });
        mockGetWithStatus.mockResolvedValueOnce({ status: 404, body: { message: "Not found" } });

        const res = await rest.getSidecarWithStatus("post-1", "hlsEncryptionKey", { cms: true });

        expect(res).toEqual({ status: 404, body: { message: "Not found" } });
        expect(mockGetWithStatus).toHaveBeenCalledWith("sidecar", {
            parentId: "post-1",
            sidecarType: "hlsEncryptionKey",
            cms: "true",
            apiVersion: "0.0.0",
        });
    });

    it("getStorageStatus delegates to http.getWithQueryParams", async () => {
        setValidConfig();
        const rest = getRest({ reset: true });
        await rest.getStorageStatus("bucket-1");
        expect(mockGetWithQueryParams).toHaveBeenCalledWith("storage/storagestatus", {
            bucketId: "bucket-1",
            apiVersion: "0.0.0",
        });
    });
});
