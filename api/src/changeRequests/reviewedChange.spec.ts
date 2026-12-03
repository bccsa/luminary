import { BadRequestException, ConflictException } from "@nestjs/common";
import { processChangeRequest } from "./processChangeRequest";
import { validateChangeRequest } from "./validateChangeRequest";
import { DocType } from "../enums";
import processPostTagDto from "./documentProcessing/processPostTagDto";

jest.mock("./validateChangeRequest", () => ({ validateChangeRequest: jest.fn() }));
jest.mock("./validateChangeRequestAccess", () => ({
    validateChangeRequestAccess: jest.fn(async () => ({ validated: true })),
}));
jest.mock("../editorial/articleMutationLock", () => ({
    withArticleMutationLocks: jest.fn((_db, _ids, _owner, task) => task()),
}));

describe("reviewed content processing (no external services)", () => {
    let db: any;
    let doc: any;
    const receipt = { proposalId: "proposal-1", reviewedBy: "editor-1", reviewedTimeUtc: 1000 };
    beforeEach(() => {
        doc = {
            _id: "content-1",
            _rev: "1-content",
            type: DocType.Content,
            parentId: "post-1",
            language: "en",
            status: "draft",
            slug: "article",
            title: "Before",
            text: "<p>Before</p>",
            publishDate: 2000,
            memberOf: ["g1"],
        };
        const parent = {
            _id: "post-1",
            type: DocType.Post,
            memberOf: ["g1"],
            tags: [],
            linkDates: true,
        };
        db = {
            getDoc: jest.fn(async (id) => ({
                docs: [structuredClone(id === "post-1" ? parent : doc)],
            })),
            checkUniqueSlug: jest.fn().mockResolvedValue(true),
            getContentByParentId: jest.fn().mockResolvedValue({
                docs: [
                    {
                        ...doc,
                        _id: "sibling",
                        language: "fr",
                        status: "published",
                        publishDate: 1000,
                    },
                ],
            }),
            upsertDoc: jest.fn().mockResolvedValue({ ok: true }),
        };
        jest.mocked(validateChangeRequest).mockImplementation(async (input) => ({
            validated: true,
            validatedData: structuredClone(input.doc),
        }));
    });

    it("sanitizes, indexes and saves only the reviewed translation with a conditional revision", async () => {
        const beforeCommit = jest.fn();
        await processChangeRequest(
            "editor-1",
            {
                doc: {
                    ...doc,
                    title: "After",
                    text: '<p onclick="bad()">After</p><script>bad()</script>',
                },
            },
            ["g1"],
            db,
            { expectedRevision: "1-content", receipt, beforeCommit },
        );
        expect(validateChangeRequest).toHaveBeenCalled();
        expect(beforeCommit).toHaveBeenCalledTimes(1);
        expect(db.upsertDoc).toHaveBeenCalledTimes(1);
        expect(db.upsertDoc).toHaveBeenCalledWith(
            expect.objectContaining({
                _id: "content-1",
                text: "<p>After</p>",
                fts: expect.any(Array),
                editorialApproval: receipt,
                status: "draft",
                publishDate: 2000,
                updatedBy: "editor-1",
            }),
            "1-content",
        );
        // An editorial patch cannot change a sibling's linked dates before or after its write.
        expect(db.upsertDoc.mock.calls.some(([saved]) => saved._id === "sibling")).toBe(false);
    });

    it("drops forged former article IDs and retains server-owned history", async () => {
        doc.previousParentIds = ["original-parent"];
        await processChangeRequest(
            "editor-1",
            { doc: { ...doc, previousParentIds: ["forged-parent"], title: "After" } },
            ["g1"],
            db,
        );
        expect(db.upsertDoc).toHaveBeenCalledWith(
            expect.objectContaining({ previousParentIds: ["original-parent"] }),
        );
    });

    it("does not write anything when a final source check detects a concurrent edit", async () => {
        await expect(
            processChangeRequest("editor-1", { doc: { ...doc, title: "After" } }, ["g1"], db, {
                expectedRevision: "1-content",
                receipt,
                beforeCommit: async () => {
                    throw new ConflictException("Concurrent edit");
                },
            }),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(db.upsertDoc).not.toHaveBeenCalled();
    });

    it("preserves normal validation errors rather than accepting the proposed patch", async () => {
        jest.mocked(validateChangeRequest).mockResolvedValue({
            validated: false,
            error: "No Translate access",
        });
        await expect(
            processChangeRequest("editor-1", { doc }, ["g1"], db, {
                expectedRevision: "1-content",
                receipt,
                beforeCommit: jest.fn(),
            }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(db.upsertDoc).not.toHaveBeenCalled();
    });

    it("checks unresolved approvals before deleting any translation of a parent article", async () => {
        db.getContentByParentId.mockResolvedValue({
            docs: [doc, { ...doc, _id: "other", editorialApproval: receipt }],
        });
        db.getDocs = jest
            .fn()
            .mockResolvedValue({ docs: [{ type: DocType.EditorialProposal, status: "applying" }] });
        await expect(
            processPostTagDto(
                { _id: "post-1", type: DocType.Post, deleteReq: 1 } as any,
                undefined,
                db,
            ),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(db.upsertDoc).not.toHaveBeenCalled();
    });
});
