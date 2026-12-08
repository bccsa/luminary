import "reflect-metadata";
import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    NotFoundException,
    ServiceUnavailableException,
} from "@nestjs/common";
import { RegroupingProposalService } from "./regroupingProposal.service";
import { EditorialCaller } from "./editorialProposal.service";
import { AclPermission, DocType } from "../enums";
import { docVersion } from "../mcp/mcpDocs";
import { validateChangeRequest } from "../changeRequests/validateChangeRequest";
import { articleReferences } from "./articleReferences";
import { maskKeyHex } from "../util/maskKey";
import { PermissionSystem } from "../permissions/permissions.service";

jest.mock("../changeRequests/validateChangeRequest", () => ({ validateChangeRequest: jest.fn() }));

describe("Regrouping proposals (in-memory CouchDB semantics)", () => {
    let docs: Map<string, any>,
        db: any,
        query: any,
        service: RegroupingProposalService,
        caller: EditorialCaller;
    const sourceId = "post-orphan",
        destinationId = "post-english",
        translationId = "translation-fr",
        referenceId = "translation-en";
    const input = (extra = {}) => ({
        translationId,
        version: docVersion(docs.get(translationId)),
        destinationArticleId: destinationId,
        destinationVersion: docVersion(docs.get(destinationId)),
        referenceTranslationId: referenceId,
        referenceVersion: docVersion(docs.get(referenceId)),
        reason: "These are translations of the same article",
        deleteEmptySource: false,
        ...extra,
    });
    const cms = () => ({ ...caller, readOptions: {} });
    const current = async (id: string) => service.describe(cms(), docs.get(id));
    const apply = async (id: string, confirm = false) =>
        service.review(
            cms(),
            docs.get(id),
            (await current(id)).reviewVersion,
            "apply",
            "Verified both articles",
            confirm,
        );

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
            getArticleReferences: jest.fn(async (id) =>
                [...docs.values()]
                    .filter(
                        (doc) =>
                            ![DocType.Sidecar, DocType.EditorialProposal].includes(doc.type) &&
                            doc._id !== id &&
                            articleReferences(doc).includes(id),
                    )
                    .map((doc) => doc._id),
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
        service = new RegroupingProposalService(db, query);
    });
    afterEach(() => jest.restoreAllMocks());

    it("submits an immutable proposal without moving or deleting and deduplicates retries", async () => {
        const source = structuredClone(docs.get(translationId));
        const result = await service.create(caller, input({ deleteEmptySource: true }));
        expect(result).toMatchObject({
            kind: "regroup_translation",
            status: "pending",
            applied: false,
            regroup: { source: { id: sourceId }, destination: { id: destinationId } },
        });
        expect(docs.get(translationId)).toEqual(source);
        expect(db.deleteDoc).not.toHaveBeenCalled();
        expect((await service.create(caller, input({ deleteEmptySource: true }))).id).toBe(
            result.id,
        );
        expect(
            [...docs.values()].filter((doc) => doc.type === DocType.EditorialProposal),
        ).toHaveLength(1);
    });

    it("moves the same translation and preserves its fields, fixes both language lists and keeps the parent by default", async () => {
        const before = structuredClone(docs.get(translationId));
        const proposal = await service.create(caller, input());
        const result = await apply(proposal.id);
        const moved = docs.get(translationId);
        expect(moved.previousParentIds).toEqual([sourceId]);
        expect(docs.get(referenceId).previousParentIds).toEqual([sourceId]);
        expect(result).toMatchObject({
            status: "applied",
            applied: true,
            regroup: { cleanup: "retained" },
        });
        for (const field of [
            "_id",
            "title",
            "text",
            "slug",
            "status",
            "publishDate",
            "expiryDate",
            "localisedImage",
            "audio",
            "video",
        ])
            expect(moved[field]).toEqual(before[field]);
        expect(moved.parentId).toBe(destinationId);
        expect(moved.parentPublishDateVisible).toBe(false);
        expect(moved.availableTranslations.sort()).toEqual(["lang-en", "lang-fr"]);
        expect(docs.get(referenceId).availableTranslations.sort()).toEqual(["lang-en", "lang-fr"]);
        expect(docs.has(sourceId)).toBe(true);
        expect(jest.mocked(validateChangeRequest)).toHaveBeenCalledWith(
            expect.anything(),
            caller.user.groups,
            db,
            { allowParentChange: true },
        );
        expect((await apply(proposal.id)).applied).toBe(true);
    });

    it("preserves existing article identities across repeated regrouping", async () => {
        docs.get(translationId).previousParentIds = ["post-earlier"];
        docs.get(referenceId).previousParentIds = ["post-other"];
        const proposal = await service.create(caller, input({ deleteEmptySource: true }));
        await apply(proposal.id, true);
        expect(docs.has(sourceId)).toBe(false);
        for (const id of [translationId, referenceId])
            expect(docs.get(id).previousParentIds).toEqual([
                "post-earlier",
                "post-orphan",
                "post-other",
            ]);
    });

    it("rechecks removal permission immediately before deleting even when the source has no tags", async () => {
        const proposal = await service.create(caller, input({ deleteEmptySource: true }));
        const references = db.getArticleReferences.getMockImplementation();
        db.getArticleReferences.mockImplementation(async (id) => {
            (caller.user.accessMap as any).g1[DocType.Post][AclPermission.Delete] = false;
            return references(id);
        });
        const result = await apply(proposal.id, true);
        expect(result.regroup.cleanup).toBe("retained");
        expect(db.deleteDoc).not.toHaveBeenCalled();
        expect(docs.get(translationId).parentId).toBe(destinationId);
    });

    it("requires separate cleanup confirmation, then removes only the empty parent and repairs tag caches", async () => {
        docs.get(sourceId).tags = ["tag-topic"];
        docs.set("tag-topic", {
            _id: "tag-topic",
            _rev: "1-test",
            type: DocType.Tag,
            memberOf: ["g1"],
            taggedDocs: [sourceId, destinationId],
        });
        const proposal = await service.create(caller, input({ deleteEmptySource: true }));
        await expect(apply(proposal.id)).rejects.toBeInstanceOf(BadRequestException);
        const result = await apply(proposal.id, true);
        expect(result.regroup.cleanup).toBe("deleted");
        expect(docs.has(sourceId)).toBe(false);
        expect(docs.has(translationId)).toBe(true);
        expect(docs.get("tag-topic").taggedDocs).toEqual([destinationId]);
        expect(db.deleteDoc).toHaveBeenCalledWith(sourceId, "1-test");
        expect((await current(proposal.id)).applied).toBe(true);
    });

    it.each(["media", "references", "translations", "privateData"])(
        "retains the old article when cleanup is unsafe because of %s",
        async (reason) => {
            if (reason === "media") {
                docs.get(sourceId).imageData = {
                    fileCollections: [{ aspectRatio: 1, imageFiles: [] }],
                };
                delete docs.get(translationId).localisedImage;
            }
            if (reason === "references")
                docs.set("referrer", {
                    _id: "referrer",
                    type: DocType.Post,
                    relatedPosts: [sourceId],
                });
            if (reason === "translations") {
                docs.set("lang-de", {
                    _id: "lang-de",
                    type: DocType.Language,
                    languageCode: "de",
                    memberOf: ["g1"],
                });
                docs.set("translation-de", {
                    ...docs.get(translationId),
                    _id: "translation-de",
                    language: "lang-de",
                });
            }
            if (reason === "privateData")
                docs.set(`sidecar-${sourceId}-hlsEncryptionKey`, {
                    _id: "key",
                    type: DocType.Sidecar,
                    data: {},
                });
            const proposal = await service.create(caller, input({ deleteEmptySource: true }));
            const result = await apply(proposal.id, true);
            expect(result.regroup.cleanup).toBe("retained");
            expect(db.deleteDoc).not.toHaveBeenCalled();
            expect(docs.get(translationId).parentId).toBe(destinationId);
            if (reason === "translations")
                expect(docs.get("translation-de").availableTranslations).toEqual(["lang-de"]);
        },
    );

    it("rejects an existing destination language and an orphan that actually has English", async () => {
        docs.set("duplicate-fr", {
            ...docs.get(translationId),
            _id: "duplicate-fr",
            parentId: destinationId,
        });
        await expect(service.create(caller, input())).rejects.toBeInstanceOf(ConflictException);
        docs.delete("duplicate-fr");
        docs.set("source-en", { ...docs.get(referenceId), _id: "source-en", parentId: sourceId });
        await expect(service.create(caller, input())).rejects.toBeInstanceOf(BadRequestException);
    });

    it("rejects different article types, mismatched English references and conflicting shared media", async () => {
        docs.get(destinationId).postType = "page";
        await expect(service.create(caller, input())).rejects.toBeInstanceOf(BadRequestException);
        docs.get(destinationId).postType = "blog";
        docs.get(sourceId).media = { hlsUrl: "https://media.test/source.m3u8" };
        await expect(service.create(caller, input())).rejects.toBeInstanceOf(ConflictException);
        delete docs.get(sourceId).media;
        docs.get(referenceId).parentId = "other-parent";
        await expect(service.create(caller, input())).rejects.toBeInstanceOf(BadRequestException);
    });

    it("requires access to every involved language and hides foreign-provider records", async () => {
        const proposal = await service.create(caller, input());
        await expect(
            service.describe({ ...caller, providerId: "other-provider" }, docs.get(proposal.id)),
        ).rejects.toBeInstanceOf(NotFoundException);
        caller.user.accessMap["g1"][DocType.Language][AclPermission.Translate] = false;
        await expect(current(proposal.id)).rejects.toBeInstanceOf(NotFoundException);
    });

    it("preserves encrypted playback when the parents own equivalent keys, without exposing them", async () => {
        const secret = "00112233445566778899aabbccddeeff";
        for (const parentId of [sourceId, destinationId]) {
            const keyId = `sidecar-${parentId}-hlsEncryptionKey`;
            docs.get(parentId).media = {
                hlsUrl: "https://media.test/shared.m3u8",
                hlsKey_id: keyId,
            };
            docs.get(parentId).mediaBucketId = "bucket-1";
            docs.set(keyId, {
                _id: keyId,
                _rev: "1-test",
                type: DocType.Sidecar,
                data: { maskedKeyHex: maskKeyHex(keyId, secret) },
            });
        }
        const proposal = await service.create(caller, input({ deleteEmptySource: true }));
        expect(JSON.stringify(proposal)).not.toContain(secret);
        const result = await apply(proposal.id, true);
        expect(result.applied).toBe(true);
        expect(result.regroup.cleanup).toBe("retained");
        expect(docs.get(translationId).parentMedia.hlsKey_id).toBe(
            `sidecar-${destinationId}-hlsEncryptionKey`,
        );
    });

    it("detects reference edits, added children and parent setting changes before moving", async () => {
        const proposal = await service.create(caller, input());
        docs.get(referenceId)._rev = "2-test";
        expect((await current(proposal.id)).stale).toBe(true);
        await expect(apply(proposal.id)).rejects.toBeInstanceOf(ConflictException);
        docs.get(referenceId)._rev = "1-test";
        docs.get(destinationId)._rev = "2-test";
        await expect(apply(proposal.id)).rejects.toBeInstanceOf(ConflictException);
        expect(docs.get(translationId).parentId).toBe(sourceId);
    });

    it("checks publish and deletion permissions again at application", async () => {
        const proposal = await service.create(caller, input({ deleteEmptySource: true }));
        caller.user.accessMap["g1"][DocType.Post][AclPermission.Publish] = false;
        await expect(apply(proposal.id, true)).rejects.toBeInstanceOf(ConflictException);
        caller.user.accessMap["g1"][DocType.Post][AclPermission.Publish] = true;
        caller.user.accessMap["g1"][DocType.Post][AclPermission.Delete] = false;
        await expect(apply(proposal.id, true)).rejects.toBeInstanceOf(ConflictException);
        expect(docs.get(translationId).parentId).toBe(sourceId);
    });

    it("recovers after the move without overwriting a later translation edit", async () => {
        const proposal = await service.create(caller, input({ deleteEmptySource: true }));
        db.insertDeleteCmd.mockRejectedValueOnce(new Error("Connection lost"));
        await expect(apply(proposal.id, true)).rejects.toBeInstanceOf(ServiceUnavailableException);
        expect(docs.get(translationId).parentId).toBe(destinationId);
        docs.get(translationId).title = "Later CMS title";
        docs.get(translationId)._rev = "3-later";
        expect((await apply(proposal.id, true)).applied).toBe(true);
        expect(docs.get(translationId).title).toBe("Later CMS title");
        expect(docs.has(sourceId)).toBe(false);
    });

    it("requires Assign across changed scopes and emits an eviction that cannot remove the moved copy", async () => {
        caller.user.accessMap["g2"] = structuredClone(caller.user.accessMap["g1"]);
        caller.user.accessMap["g2"][DocType.Group][AclPermission.Assign] = false;
        docs.get(destinationId).memberOf = ["g2"];
        docs.get(referenceId).memberOf = ["g2"];
        const proposal = await service.create(caller, input());
        await expect(apply(proposal.id)).rejects.toBeInstanceOf(ConflictException);
        caller.user.accessMap["g2"][DocType.Group][AclPermission.Assign] = true;
        await apply(proposal.id);
        const eviction = db.insertDeleteCmd.mock.calls.find(
            ([options]) => options.reason === "permissionChange",
        )[0];
        expect(eviction.prevDoc.memberOf).toEqual(["g1"]);
        expect(eviction.doc.memberOf).toEqual(["g2"]);
        expect(eviction.updatedTimeUtc).toBeLessThanOrEqual(docs.get(translationId).updatedTimeUtc);
        caller.user.accessMap["g1"][DocType.Post][AclPermission.CmsView] = false;
        await expect(current(proposal.id)).rejects.toBeInstanceOf(NotFoundException);
    });

    it("finishes an interrupted final status write after the empty parent has already been removed", async () => {
        const proposal = await service.create(caller, input({ deleteEmptySource: true }));
        const insert = db.insertDoc.getMockImplementation();
        let fail = true;
        db.insertDoc.mockImplementation(async (doc) => {
            if (doc.type === DocType.EditorialProposal && doc.status === "applied" && fail) {
                fail = false;
                throw new Error("Status write interrupted");
            }
            return insert(doc);
        });
        await expect(apply(proposal.id, true)).rejects.toBeInstanceOf(ServiceUnavailableException);
        expect(docs.has(sourceId)).toBe(false);
        expect(docs.get(proposal.id).status).toBe("applying");
        const title = docs.get(translationId).title;
        expect((await apply(proposal.id, true)).applied).toBe(true);
        expect(docs.get(translationId).title).toBe(title);
    });

    it("bounds authoritative child checks before performing any move", async () => {
        db.getArticleChildren.mockResolvedValue(
            Array.from({ length: 101 }, (_, index) => ({
                id: `content-${index}`,
                language: "lang-fr",
            })),
        );
        await expect(service.create(caller, input())).rejects.toBeInstanceOf(BadRequestException);
        expect(docs.get(translationId).parentId).toBe(sourceId);
    });

    it("rejects a pending proposal without moving anything and disallows MCP decisions", async () => {
        const proposal = await service.create(caller, input());
        await expect(
            service.review(
                caller,
                docs.get(proposal.id),
                proposal.reviewVersion,
                "apply",
                "",
                false,
            ),
        ).rejects.toBeInstanceOf(ForbiddenException);
        const result = await service.review(
            cms(),
            docs.get(proposal.id),
            proposal.reviewVersion,
            "reject",
            "These articles have different meaning",
        );
        expect(result.status).toBe("rejected");
        expect(docs.get(translationId).parentId).toBe(sourceId);
    });
});
