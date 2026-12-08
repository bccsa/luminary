import { ConflictException } from "@nestjs/common";
import { DbService } from "./db.service";
import { DocType } from "../enums";

describe("reviewed document writes (no CouchDB)", () => {
    const content = {
        _id: "article",
        _rev: "1-old",
        type: DocType.Content,
        title: "Before",
        status: "draft",
        memberOf: ["g1"],
    };
    let db: any;
    beforeEach(() => {
        db = Object.create(DbService.prototype);
        db.getDoc = jest.fn().mockResolvedValue({ docs: [structuredClone(content)] });
        db.insertDoc = jest.fn().mockResolvedValue({ ok: true });
        db.calculateDiff = jest.fn().mockReturnValue({ title: "After" });
        db.insertDeleteCmd = jest.fn();
    });

    it("refuses a stale expected revision before performing any side effects", async () => {
        await expect(
            db.upsertDoc({ ...content, title: "After" }, "0-stale"),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(db.insertDoc).not.toHaveBeenCalled();
        expect(db.insertDeleteCmd).not.toHaveBeenCalled();
    });

    it("uses the checked CouchDB revision and disables conflict retry for a reviewed save", async () => {
        await db.upsertDoc({ ...content, title: "After" }, "1-old");
        expect(db.insertDoc).toHaveBeenCalledWith(
            expect.objectContaining({ _rev: "1-old", title: "After" }),
            0,
        );
    });

    it("preserves the server receipt on an ordinary save rather than trusting a client-supplied one", async () => {
        const receipt = { proposalId: "original", reviewedBy: "editor", reviewedTimeUtc: 1000 };
        db.getDoc.mockResolvedValue({ docs: [{ ...content, editorialApproval: receipt }] });
        await db.upsertDoc({
            ...content,
            title: "After",
            editorialApproval: { proposalId: "forged" },
        });
        expect(db.insertDoc).toHaveBeenCalledWith(
            expect.objectContaining({ editorialApproval: receipt }),
            50,
        );
    });

    it("surfaces a CouchDB revision conflict without rereading or retrying", async () => {
        db.ensureConnected = jest.fn();
        db.db = {
            insert: jest
                .fn()
                .mockRejectedValue({ statusCode: 409, reason: "Document update conflict." }),
        };
        await expect(DbService.prototype.insertDoc.call(db, content, 0)).rejects.toBeInstanceOf(
            ConflictException,
        );
        expect(db.db.insert).toHaveBeenCalledTimes(1);
        expect(db.getDoc).not.toHaveBeenCalled();
    });

    it("prevents a cascade from deleting a translation with an unresolved approval receipt", async () => {
        db.getDoc.mockImplementation(async (id) => ({
            docs: [
                id === "article"
                    ? { ...content, editorialApproval: { proposalId: "pending-review" } }
                    : { type: DocType.EditorialProposal, status: "applying" },
            ],
        }));
        await expect(db.upsertDoc({ ...content, deleteReq: 1 })).rejects.toBeInstanceOf(
            ConflictException,
        );
        expect(db.insertDeleteCmd).not.toHaveBeenCalled();
    });
});
