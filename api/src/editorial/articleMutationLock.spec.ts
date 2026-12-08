import { ConflictException, ServiceUnavailableException } from "@nestjs/common";
import { retireArticle, withArticleMutationLocks } from "./articleMutationLock";
import { DocType, SidecarType } from "../enums";

describe("article mutation locks", () => {
    let docs: Map<string, any>, db: any;
    beforeEach(() => {
        docs = new Map();
        db = {
            getDoc: jest.fn(async (id) => ({
                docs: docs.has(id) ? [structuredClone(docs.get(id))] : [],
            })),
            insertDoc: jest.fn(async (doc) => {
                const existing = docs.get(doc._id);
                if (existing && existing._rev !== doc._rev) throw new ConflictException("Conflict");
                const rev = `${existing ? Number.parseInt(existing._rev) + 1 : 1}-test`;
                docs.set(doc._id, { ...structuredClone(doc), _rev: rev });
                return { ok: true, rev };
            }),
        };
    });

    it("acquires locks in a stable order and releases them after a successful mutation", async () => {
        await withArticleMutationLocks(db, ["b", "a", "b"], "request-1", async () => {
            expect(docs.get("sidecar-a-editorialMutationLock").data.owner).toBe("request-1");
            expect(docs.get("sidecar-b-editorialMutationLock").data.owner).toBe("request-1");
        });
        expect(db.insertDoc.mock.calls.slice(0, 2).map(([doc]) => doc.parentId)).toEqual([
            "a",
            "b",
        ]);
        expect(
            [...docs.values()].every((doc) => !doc.data.owner && doc.type === DocType.Sidecar),
        ).toBe(true);
        expect(Object.values(SidecarType)).not.toContain("editorialMutationLock");
    });

    it("rejects a concurrent article edit while regrouping owns the parent", async () => {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        let entered!: () => void;
        const started = new Promise<void>((resolve) => {
            entered = resolve;
        });
        const regrouping = withArticleMutationLocks(db, ["post-source"], "proposal-1", async () => {
            entered();
            await gate;
        });
        await started;
        const callback = jest.fn();
        await expect(
            withArticleMutationLocks(db, ["post-source"], "cms-edit", callback),
        ).rejects.toBeInstanceOf(ServiceUnavailableException);
        expect(callback).not.toHaveBeenCalled();
        release();
        await regrouping;
    });

    it("releases locks on handled errors and never expires a stranded writer's lock", async () => {
        await expect(
            withArticleMutationLocks(db, ["post-source"], "request", async () => {
                throw new Error("Validation failed");
            }),
        ).rejects.toThrow("Validation failed");
        expect(docs.get("sidecar-post-source-editorialMutationLock").data.owner).toBeUndefined();
        docs.get("sidecar-post-source-editorialMutationLock").data = {
            owner: "interrupted-request",
            startedTimeUtc: 1,
        };
        await expect(
            withArticleMutationLocks(db, ["post-source"], "new-request", jest.fn()),
        ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it("never steals a failed-release lock, including for the same proposal", async () => {
        const insert = db.insertDoc.getMockImplementation();
        let fail = true;
        db.insertDoc.mockImplementation(async (doc) => {
            if (!doc.data.owner && fail) {
                fail = false;
                throw new Error("DB unavailable");
            }
            return insert(doc);
        });
        await expect(
            withArticleMutationLocks(db, ["post-source"], "proposal-1", async () => {}),
        ).rejects.toBeInstanceOf(ServiceUnavailableException);
        expect(docs.get("sidecar-post-source-editorialMutationLock").data.owner).toBe("proposal-1");
        const callback = jest.fn();
        await expect(
            withArticleMutationLocks(db, ["post-source"], "proposal-1", callback),
        ).rejects.toBeInstanceOf(ServiceUnavailableException);
        expect(callback).not.toHaveBeenCalled();
        // Operator recovery after all API writers have been drained.
        docs.get("sidecar-post-source-editorialMutationLock").data = {};
        await withArticleMutationLocks(db, ["post-source"], "proposal-1", callback);
        expect(callback).toHaveBeenCalledTimes(1);
        expect(docs.get("sidecar-post-source-editorialMutationLock").data.owner).toBeUndefined();
    });

    it("bounds the number of coordinated references before allocating lock documents", async () => {
        await expect(
            withArticleMutationLocks(
                db,
                Array.from({ length: 257 }, (_, index) => `post-${index}`),
                "request",
                jest.fn(),
            ),
        ).rejects.toThrow("256");
        expect(db.insertDoc).not.toHaveBeenCalled();
    });

    it("retains a retirement guard after releasing the lock and only lets its original proposal finish cleanup", async () => {
        await withArticleMutationLocks(db, ["post-source"], "proposal-1", async () =>
            retireArticle(db, "post-source", "proposal-1", "post-destination"),
        );
        const lock = docs.get("sidecar-post-source-editorialMutationLock");
        expect(lock.data.owner).toBeUndefined();
        expect(lock.retiredInto).toBe("post-destination");
        await expect(
            withArticleMutationLocks(db, ["post-source"], "stale-client", jest.fn()),
        ).rejects.toBeInstanceOf(ConflictException);
        const finish = jest.fn();
        await withArticleMutationLocks(db, ["post-source"], "proposal-1", finish);
        expect(finish).toHaveBeenCalledTimes(1);
        expect(docs.get("sidecar-post-source-editorialMutationLock").retiredInto).toBe(
            "post-destination",
        );
    });
});
