import { ConflictException } from "@nestjs/common";
import { DbService } from "./db.service";
import { DocType } from "../enums";
import processPostTagDto from "../changeRequests/documentProcessing/processPostTagDto";

function service(existing: any) {
    const db: any = Object.create(DbService.prototype);
    db.getDoc = jest.fn(async () => ({ docs: [structuredClone(existing)] }));
    db.insertDoc = jest.fn(async () => ({ ok: true, id: existing._id, rev: "3-test" }));
    db.calculateDiff = jest.fn(() => ({}));
    return db;
}

describe("regrouping conditional writes (no database)", () => {
    const content = () => ({
        _id: "content-fr",
        type: DocType.Content,
        _rev: "2-test",
        updatedTimeUtc: Date.now() + 10000,
        parentId: "post-1",
        parentType: DocType.Post,
        status: "draft",
        title: "Before",
        articleRegroupingId: "sidecar-receipt",
    });

    it("rejects stale revisions rather than overwriting a newer edit", async () => {
        const current = content(),
            db = service(current);
        await expect(db.upsertDoc({ ...current, title: "After" }, "1-test")).rejects.toBeInstanceOf(
            ConflictException,
        );
        expect(db.insertDoc).not.toHaveBeenCalled();
    });
    it("uses one conditional write and advances the timestamp past its eviction", async () => {
        const current = content(),
            db = service(current);
        await db.upsertDoc({ ...current, title: "After" }, "2-test");
        expect(db.insertDoc).toHaveBeenCalledWith(
            expect.objectContaining({ _rev: "2-test", updatedTimeUtc: current.updatedTimeUtc + 1 }),
            0,
        );
    });
    it("ordinary clients cannot replace a server-issued regrouping receipt", async () => {
        const current = content(),
            db = service(current);
        await db.upsertDoc({ ...current, title: "After", articleRegroupingId: "forged" });
        expect(db.insertDoc.mock.calls[0][0].articleRegroupingId).toBe("sidecar-receipt");
    });
    it("keeps an interrupted move recoverable before deleting its translation", async () => {
        const current = content(),
            db = service(current);
        db.getDoc.mockImplementation(async (id) => ({
            docs: [id === current._id ? current : { status: "applying" }],
        }));
        await expect(db.upsertDoc({ ...current, deleteReq: true })).rejects.toBeInstanceOf(
            ConflictException,
        );
        expect(db.insertDoc).not.toHaveBeenCalled();
    });
    it("checks all children before cascading any parent deletion", async () => {
        const db: any = {
            getContentByParentId: jest.fn(async () => ({
                docs: [{ _id: "first" }, { _id: "second", articleRegroupingId: "receipt" }],
            })),
            getDoc: jest.fn(async () => ({ docs: [{ status: "applying" }] })),
            upsertDoc: jest.fn(),
        };
        await expect(
            processPostTagDto(
                { _id: "post", type: DocType.Post, deleteReq: true } as any,
                undefined,
                db,
            ),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(db.upsertDoc).not.toHaveBeenCalled();
    });
});
