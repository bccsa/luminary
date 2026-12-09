import "reflect-metadata";
import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { ArticleRegroupingService, RegroupingCaller } from "./articleRegrouping.service";
import { AclPermission, DocType } from "../enums";
import { docVersion } from "./mcpDocs";
import { validateChangeRequest } from "../changeRequests/validateChangeRequest";
import { PermissionSystem } from "../permissions/permissions.service";

jest.mock("../changeRequests/validateChangeRequest", () => ({ validateChangeRequest: jest.fn() }));

describe("Direct MCP regrouping (in-memory CouchDB semantics)", () => {
    let docs: Map<string, any>,
        db: any,
        query: any,
        service: ArticleRegroupingService,
        caller: RegroupingCaller;
    const sourceId = "post-orphan",
        destinationId = "post-english",
        translationId = "translation-fr",
        referenceId = "translation-en";
    const input = (extra = {}) => ({
        mode: "apply" as const,
        translationId,
        version: docVersion(docs.get(translationId)),
        destinationArticleId: destinationId,
        destinationVersion: docVersion(docs.get(destinationId)),
        referenceTranslationId: referenceId,
        referenceVersion: docVersion(docs.get(referenceId)),
        reason: "These are translations of the same article",
        deleteEmptySource: false as const,
        ...extra,
    });
    const apply = async (args = input()) =>
        service.apply(caller, (await service.prepare(caller, args)).operation);
    beforeEach(() => {
        docs = new Map(
            [
                {
                    _id: sourceId,
                    type: DocType.Post,
                    _rev: "1-test",
                    postType: "blog",
                    memberOf: ["g1"],
                    tags: [],
                    publishDateVisible: true,
                },
                {
                    _id: destinationId,
                    type: DocType.Post,
                    _rev: "1-test",
                    postType: "blog",
                    memberOf: ["g1"],
                    tags: [],
                    publishDateVisible: false,
                },
                {
                    _id: "lang-en",
                    type: DocType.Language,
                    _rev: "1-test",
                    languageCode: "en",
                    name: "English",
                    memberOf: ["g1"],
                },
                {
                    _id: "lang-fr",
                    type: DocType.Language,
                    _rev: "1-test",
                    languageCode: "fr",
                    name: "French",
                    memberOf: ["g1"],
                },
                {
                    _id: translationId,
                    _rev: "1-test",
                    type: DocType.Content,
                    parentId: sourceId,
                    parentType: DocType.Post,
                    memberOf: ["g1"],
                    language: "lang-fr",
                    title: "Un article",
                    text: "<p>Texte français.</p>",
                    slug: "un-article",
                    status: "published",
                    publishDate: 1000,
                    expiryDate: 9000000000000,
                    updatedTimeUtc: 1000,
                    localisedImage: "image-fr",
                    audio: "audio-fr",
                    video: "video-fr",
                },
                {
                    _id: referenceId,
                    _rev: "1-test",
                    type: DocType.Content,
                    parentId: destinationId,
                    parentType: DocType.Post,
                    memberOf: ["g1"],
                    language: "lang-en",
                    title: "An article",
                    text: "<p>English text.</p>",
                    slug: "an-article",
                    status: "published",
                    publishDate: 2000,
                    updatedTimeUtc: 2000,
                },
            ].map((doc) => [doc._id, doc]),
        );
        const insert = async (doc: any) => {
            const existing = docs.get(doc._id);
            if (existing && existing._rev !== doc._rev)
                throw new ConflictException("Document update conflict");
            const rev = `${existing ? Number.parseInt(existing._rev) + 1 : 1}-test`;
            docs.set(doc._id, { ...structuredClone(doc), _rev: rev });
            return { ok: true, id: doc._id, rev };
        };
        db = {
            getDoc: jest.fn(async (id) => ({
                docs: docs.has(id) ? [structuredClone(docs.get(id))] : [],
            })),
            insertDoc: jest.fn(insert),
            upsertDoc: jest.fn(async (doc, revision) => {
                if (docs.get(doc._id)?._rev !== revision)
                    throw new ConflictException("Stale conditional write");
                return insert({ ...doc, _rev: revision, updatedTimeUtc: Date.now() });
            }),
            deleteDoc: jest.fn(async (id, revision) => {
                if (docs.get(id)?._rev !== revision)
                    throw new ConflictException("Stale parent deletion");
                docs.delete(id);
                return { ok: true };
            }),
            insertDeleteCmd: jest.fn().mockResolvedValue({ ok: true }),
            checkUniqueSlug: jest.fn().mockResolvedValue(true),
            getDocs: jest.fn(async (ids, types) => ({
                docs: ids
                    .map((id) => docs.get(id))
                    .filter((doc) => doc && types.includes(doc.type))
                    .map((doc) => structuredClone(doc)),
            })),
            getContentByParentId: jest.fn(async (parent) => ({
                docs: [...docs.values()]
                    .filter((doc) => doc.type === DocType.Content && doc.parentId === parent)
                    .map((doc) => structuredClone(doc)),
            })),
            getArticleChildren: jest.fn(async (parent) =>
                [...docs.values()]
                    .filter(
                        (doc) =>
                            doc.type === DocType.Content &&
                            doc.parentId === parent &&
                            !doc.deleteReq,
                    )
                    .slice(0, 101)
                    .map((doc) => ({
                        id: doc._id,
                        revision: doc._rev,
                        language: doc.language,
                        status: doc.status,
                        title: doc.title,
                        previousParentIds: doc.previousParentIds,
                    })),
            ),
        };
        const permissions = Object.fromEntries(
            Object.values(AclPermission).map((permission) => [permission, true]),
        );
        caller = {
            providerId: "provider-1",
            user: {
                userId: "editor-1",
                groups: ["editors"],
                accessMap: {
                    g1: {
                        [DocType.Post]: { ...permissions },
                        [DocType.Language]: { ...permissions },
                        [DocType.Group]: { ...permissions },
                    },
                } as any,
            },
            readOptions: { mcp: true },
        };
        query = {
            getReadableDocs: jest.fn(async (ids, user, options) => {
                const read = options.mcp ? AclPermission.McpView : AclPermission.CmsView;
                return ids
                    .map((id) => docs.get(id))
                    .filter(
                        (doc) =>
                            doc &&
                            doc.memberOf?.some(
                                (group) =>
                                    user.accessMap[group]?.[
                                        doc.type === DocType.Content ? DocType.Post : doc.type
                                    ]?.[read],
                            ),
                    )
                    .map((doc) => structuredClone(doc));
            }),
        };
        jest.mocked(validateChangeRequest).mockImplementation(async (change) => ({
            validated: true,
            validatedData: { ...structuredClone(change.doc), parentType: DocType.Post },
        }));
        jest.spyOn(PermissionSystem, "getAccessMap").mockImplementation(
            () => caller.user.accessMap,
        );
        service = new ArticleRegroupingService(db, query);
    });
    afterEach(() => jest.restoreAllMocks());

    it("prepares without storing a proposal or changing an article", async () => {
        const original = structuredClone(docs.get(translationId));
        const result = await service.prepare(caller, input());
        expect(result.resumed).toBe(false);
        expect(result.operation.live).toBe(true);
        expect(db.insertDoc).not.toHaveBeenCalled();
        expect(docs.get(translationId)).toEqual(original);
    });
    it("links directly, retains the source, and preserves content, IDs and reader activity", async () => {
        const original = structuredClone(docs.get(translationId));
        const result = await apply();
        const moved = docs.get(translationId);
        expect(result).toMatchObject({
            status: "applied",
            applied: true,
            sourceRetained: true,
            translationId,
            destinationArticleId: destinationId,
        });
        for (const field of [
            "_id",
            "title",
            "text",
            "language",
            "slug",
            "status",
            "publishDate",
            "expiryDate",
            "localisedImage",
            "audio",
            "video",
        ])
            expect(moved[field]).toEqual(original[field]);
        expect(moved.parentId).toBe(destinationId);
        expect(moved.previousParentIds).toContain(sourceId);
        expect(docs.get(referenceId).previousParentIds).toContain(sourceId);
        expect(moved.availableTranslations.sort()).toEqual(["lang-en", "lang-fr"]);
        expect(docs.has(sourceId)).toBe(true);
        expect(db.deleteDoc).not.toHaveBeenCalled();
        expect([...docs.values()].some((doc) => doc.type === DocType.EditorialProposal)).toBe(
            false,
        );
        expect(db.insertDeleteCmd).toHaveBeenCalledWith(
            expect.objectContaining({ updatedTimeUtc: moved.updatedTimeUtc }),
        );
    });
    it("does not require live confirmation for draft-only articles", async () => {
        docs.get(translationId).status = "draft";
        docs.get(referenceId).status = "draft";
        expect((await service.prepare(caller, input())).operation.live).toBe(false);
    });
    it("returns an identical retry without moving or writing again", async () => {
        const args = input();
        await apply(args);
        const count = db.insertDoc.mock.calls.length;
        const prepared = await service.prepare(caller, args);
        expect(prepared.resumed).toBe(true);
        expect((await service.apply(caller, prepared.operation)).duplicate).toBe(true);
        // Only coordination lock acquire/release writes are repeated.
        const changes = db.insertDoc.mock.calls.slice(count).map((call) => call[0]);
        expect(changes.every((doc) => doc.sidecarType === "editorialMutationLock")).toBe(true);
    });
    it.each(["version", "destinationVersion", "referenceVersion"])(
        "rejects stale %s before writing",
        async (field) => {
            await expect(
                service.prepare(caller, input({ [field]: "0000000000000000" })),
            ).rejects.toBeInstanceOf(ConflictException);
            expect(db.insertDoc).not.toHaveBeenCalled();
        },
    );
    it("rejects a source with English and a destination with the source language", async () => {
        docs.set("source-en", { ...docs.get(referenceId), _id: "source-en", parentId: sourceId });
        await expect(service.prepare(caller, input())).rejects.toThrow(
            "already has an English translation",
        );
        docs.delete("source-en");
        docs.set("destination-fr", {
            ...docs.get(translationId),
            _id: "destination-fr",
            parentId: destinationId,
        });
        await expect(service.prepare(caller, input())).rejects.toThrow("already has a translation");
        expect(db.insertDoc).not.toHaveBeenCalled();
    });
    it("rejects duplicate language records, wrong post types and non-English references", async () => {
        docs.set("duplicate", { ...docs.get(referenceId), _id: "duplicate" });
        await expect(service.prepare(caller, input())).rejects.toThrow("duplicate translations");
        docs.delete("duplicate");
        docs.get(destinationId).postType = "page";
        await expect(service.prepare(caller, input())).rejects.toThrow("same article type");
        docs.get(destinationId).postType = "blog";
        docs.get("lang-en").languageCode = "de";
        await expect(service.prepare(caller, input())).rejects.toThrow("English translation");
    });
    it("rejects missing Edit/Publish permissions using the current permission graph", async () => {
        caller.user.accessMap["g1"][DocType.Post][AclPermission.Edit] = false;
        await expect(service.prepare(caller, input())).rejects.toBeInstanceOf(ForbiddenException);
        caller.user.accessMap["g1"][DocType.Post][AclPermission.Edit] = true;
        caller.user.accessMap["g1"][DocType.Post][AclPermission.Publish] = false;
        await expect(service.prepare(caller, input())).rejects.toBeInstanceOf(ForbiddenException);
        expect(db.insertDoc).not.toHaveBeenCalled();
    });
    it("rechecks permissions and fingerprints immediately before applying", async () => {
        const prepared = await service.prepare(caller, input());
        caller.user.accessMap["g1"][DocType.Post][AclPermission.Publish] = false;
        await expect(service.apply(caller, prepared.operation)).rejects.toBeInstanceOf(
            ForbiddenException,
        );
        caller.user.accessMap["g1"][DocType.Post][AclPermission.Publish] = true;
        docs.get(referenceId)._rev = "2-test";
        await expect(service.apply(caller, prepared.operation)).rejects.toBeInstanceOf(
            ConflictException,
        );
        expect(docs.get(translationId).parentId).toBe(sourceId);
    });
    it.each(["media", "localized image"])("refuses mismatched %s", async (kind) => {
        if (kind === "media") docs.get(sourceId).media = { hlsUrl: "different.m3u8" };
        else docs.get(sourceId).imageData = { fileCollections: [{ id: "different" }] };
        await expect(service.prepare(caller, input())).rejects.toBeInstanceOf(ConflictException);
        expect(db.insertDoc).not.toHaveBeenCalled();
    });
    it("recovers an interrupted move without overwriting a later content edit", async () => {
        const args = input();
        db.insertDeleteCmd.mockRejectedValueOnce(new Error("connection lost"));
        await expect(apply(args)).rejects.toThrow();
        expect(docs.get(translationId).parentId).toBe(destinationId);
        docs.get(translationId).title = "A later CMS edit";
        docs.get(translationId)._rev = "9-test";
        const result = await apply(args);
        expect(result.status).toBe("applied");
        expect(docs.get(translationId).title).toBe("A later CMS edit");
        expect(
            [...docs.values()].filter((doc) => doc.sidecarType === "mcpArticleRegrouping"),
        ).toHaveLength(1);
    });
    it("recovers when only the final receipt write fails", async () => {
        const args = input(),
            insert = db.insertDoc.getMockImplementation();
        let fail = true;
        db.insertDoc.mockImplementation(async (doc) => {
            if (fail && doc.sidecarType === "mcpArticleRegrouping" && doc.status === "applied") {
                fail = false;
                throw new Error("lost reply");
            }
            return insert(doc);
        });
        await expect(apply(args)).rejects.toThrow();
        const moved = structuredClone(docs.get(translationId));
        expect((await apply(args)).applied).toBe(true);
        expect(docs.get(translationId)).toEqual(moved);
    });
    it("requires Assign when the destination changes visibility groups", async () => {
        docs.get(destinationId).memberOf = ["g2"];
        caller.user.accessMap["g2"] = structuredClone(caller.user.accessMap["g1"]);
        caller.user.accessMap["g2"][DocType.Group][AclPermission.Assign] = false;
        await expect(service.prepare(caller, input())).rejects.toBeInstanceOf(ForbiddenException);
        expect(db.insertDoc).not.toHaveBeenCalled();
    });
    it("detects a translation added after preparation", async () => {
        const prepared = await service.prepare(caller, input());
        docs.set("new-fr", { ...docs.get(translationId), _id: "new-fr", parentId: destinationId });
        await expect(service.apply(caller, prepared.operation)).rejects.toBeInstanceOf(
            ConflictException,
        );
        expect(docs.get(translationId).parentId).toBe(sourceId);
    });
    it("serializes simultaneous attempts and permits a safe later retry", async () => {
        const args = input(),
            prepared = await service.prepare(caller, args);
        const outcomes = await Promise.allSettled([
            service.apply(caller, prepared.operation),
            service.apply(caller, prepared.operation),
        ]);
        expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
        expect((await apply(args)).applied).toBe(true);
        expect(
            [...docs.values()].filter(
                (doc) => doc.type === DocType.Content && doc.language === "lang-fr",
            ),
        ).toHaveLength(1);
    });
    it("bounds authoritative children and rejects parent cleanup", async () => {
        db.getArticleChildren.mockResolvedValue(
            Array.from({ length: 101 }, (_, n) => ({ id: `extra-${n}`, language: "lang-fr" })),
        );
        await expect(service.prepare(caller, input())).rejects.toBeInstanceOf(BadRequestException);
        await expect(service.prepare(caller, input({ deleteEmptySource: true }))).rejects.toThrow();
        expect(db.insertDoc).not.toHaveBeenCalled();
    });
});
