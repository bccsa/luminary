import "reflect-metadata";
import {
    BadRequestException,
    ConflictException,
    NotFoundException,
    ServiceUnavailableException,
    ForbiddenException,
} from "@nestjs/common";
import { EditorialCaller, EditorialProposalService } from "./editorialProposal.service";
import { AclPermission, DocType } from "../enums";
import { docVersion } from "../mcp/mcpDocs";
import { validateChangeRequest } from "../changeRequests/validateChangeRequest";
import { processChangeRequest } from "../changeRequests/processChangeRequest";
jest.mock("../changeRequests/processChangeRequest", () => ({ processChangeRequest: jest.fn() }));

describe("EditorialProposalService (no external services)", () => {
    let docs: Map<string, any>;
    let db: any;
    let query: any;
    let service: EditorialProposalService;
    let caller: EditorialCaller;
    const sourceId = "translation-1";
    const input = (changes = { title: "Proposed title" } as any) => ({
        translationId: sourceId,
        version: docVersion(docs.get(sourceId)),
        reason: "Improve the article",
        changes,
    });

    beforeEach(() => {
        docs = new Map(
            [
                {
                    _id: "post-1",
                    _rev: "1-parent",
                    type: DocType.Post,
                    memberOf: ["g1"],
                    postType: "blog",
                },
                { _id: "lang-en", type: DocType.Language, memberOf: ["g1"], languageCode: "en" },
                {
                    _id: sourceId,
                    _rev: "1-source",
                    type: DocType.Content,
                    parentId: "post-1",
                    language: "lang-en",
                    title: "Original title",
                    status: "draft",
                    text: "<p>Original body</p>",
                },
            ].map((doc) => [doc._id, doc]),
        );
        db = {
            getDoc: jest.fn(async (id) => ({
                docs: docs.has(id) ? [structuredClone(docs.get(id))] : [],
            })),
            insertDoc: jest.fn(async (doc) => {
                const existing = docs.get(doc._id);
                if (existing && doc._rev !== existing._rev) throw new ConflictException("Conflict");
                const rev = `${existing ? Number.parseInt(existing._rev) + 1 : 1}-test`;
                docs.set(doc._id, { ...structuredClone(doc), _rev: rev });
                return { ok: true, id: doc._id, rev };
            }),
            executeFindQuery: jest.fn(async (q) => {
                let found = [...docs.values()].filter(
                    (doc) =>
                        doc.type === q.selector.type && doc.providerId === q.selector.providerId,
                );
                const after = q.selector.$or;
                if (after)
                    found = found.filter(
                        (doc) =>
                            doc.createdTimeUtc < after[0].createdTimeUtc.$lt ||
                            (doc.createdTimeUtc === after[1].createdTimeUtc &&
                                doc._id < after[1]._id.$lt),
                    );
                found.sort(
                    (a, b) => b.createdTimeUtc - a.createdTimeUtc || (a._id < b._id ? 1 : -1),
                );
                return {
                    docs: found
                        .slice(0, q.limit)
                        .map((doc) => Object.fromEntries(q.fields.map((key) => [key, doc[key]]))),
                };
            }),
        };
        query = {
            getReadableDocs: jest.fn(async (ids) =>
                ids
                    .map((id) => docs.get(id))
                    .filter(Boolean)
                    .map((doc) => structuredClone(doc)),
            ),
        };
        caller = {
            providerId: "provider-1",
            user: {
                groups: ["editors"],
                userId: "editor-1",
                accessMap: {
                    g1: {
                        [DocType.Post]: {
                            [AclPermission.McpView]: true,
                            [AclPermission.CmsView]: true,
                            [AclPermission.Translate]: true,
                        },
                        [DocType.Language]: {
                            [AclPermission.McpView]: true,
                            [AclPermission.CmsView]: true,
                            [AclPermission.Translate]: true,
                        },
                    },
                } as any,
            },
            readOptions: { mcp: true },
        };
        service = new EditorialProposalService(db, query);
        jest.mocked(processChangeRequest).mockReset();
        jest.mocked(processChangeRequest).mockImplementation(
            async (user, change, _groups, _db, options) => {
                await options.beforeCommit(change.doc);
                if (docs.get(change.doc._id)._rev !== options.expectedRevision)
                    throw new ConflictException("Concurrent article edit");
                docs.set(change.doc._id, {
                    ...structuredClone(change.doc),
                    _rev: "2-source",
                    updatedBy: user,
                    editorialApproval: options.receipt,
                });
                return { result: { ok: true } as any };
            },
        );
    });

    it("stores sanitized before/after values separately and recognizes an identical retry", async () => {
        const original = structuredClone(docs.get(sourceId));
        const args = input({
            title: "Revised title",
            summary: "New summary",
            text: '<p onclick="x()">Safe</p><script>bad()</script>',
        });
        const result = await service.create(caller, args);
        const stored = docs.get(result.id);
        expect(result).toMatchObject({
            status: "pending",
            applied: false,
            duplicate: false,
            stale: false,
        });
        expect(stored).toMatchObject({
            createdBy: "editor-1",
            providerId: "provider-1",
            parentId: "post-1",
            language: "lang-en",
            impact: "draft",
            changes: {
                title: { before: "Original title", after: "Revised title" },
                summary: { before: null, after: "New summary" },
                text: { before: "<p>Original body</p>", after: "<p>Safe</p>" },
            },
        });
        expect(db.insertDoc).toHaveBeenCalledWith(expect.objectContaining({ _id: result.id }), 0);
        const retry = await service.create(caller, args);
        expect(retry).toMatchObject({
            id: result.id,
            duplicate: true,
            createdTimeUtc: result.createdTimeUtc,
        });
        expect(db.insertDoc).toHaveBeenCalledTimes(1);
        expect(docs.get(sourceId)).toEqual(original);
        expect(
            [...docs.values()].filter((doc) => doc.type === DocType.EditorialProposal),
        ).toHaveLength(1);
    });

    it("deduplicates racing submissions without updating any existing revision", async () => {
        const results = await Promise.all([
            service.create(caller, input()),
            service.create(caller, input()),
        ]);
        expect(results[0].id).toBe(results[1].id);
        expect(results.map((r) => r.duplicate).sort()).toEqual([false, true]);
        expect(db.insertDoc.mock.calls.every(([, retries]) => retries === 0)).toBe(true);
    });

    it("refuses a stale version before storing anything", async () => {
        const args = input();
        docs.get(sourceId).title = "New CMS edit";
        await expect(service.create(caller, args)).rejects.toBeInstanceOf(ConflictException);
        expect(db.insertDoc).not.toHaveBeenCalled();
    });

    it.each(["parentId", "language", "status", "publishDate", "deleteReq", "_id", "createdBy"])(
        "rejects unsupported %s changes",
        async (field) => {
            await expect(
                service.create(caller, input({ title: "New title", [field]: "injected" })),
            ).rejects.toBeInstanceOf(BadRequestException);
            expect(db.insertDoc).not.toHaveBeenCalled();
        },
    );

    it("rejects empty, no-op and sanitized no-op patches", async () => {
        for (const patch of [
            {},
            { title: "Original title" },
            { text: '<p onclick="x()">Original body</p>' },
        ])
            await expect(service.create(caller, input(patch))).rejects.toBeInstanceOf(
                BadRequestException,
            );
        expect(db.insertDoc).not.toHaveBeenCalled();
    });

    it.each([DocType.Post, DocType.Language])(
        "requires Translate on %s even with read access",
        async (type) => {
            delete caller.user.accessMap["g1"][type][AclPermission.Translate];
            await expect(service.create(caller, input())).rejects.toBeInstanceOf(NotFoundException);
            expect(db.insertDoc).not.toHaveBeenCalled();
        },
    );

    it("refuses unlinked callers and unreadable parent/language documents", async () => {
        delete caller.user.userId;
        await expect(service.create(caller, input())).rejects.toBeInstanceOf(BadRequestException);
        caller.user.userId = "editor-1";
        query.getReadableDocs.mockImplementation(async (ids) =>
            ids
                .filter((id) => id !== "post-1")
                .map((id) => docs.get(id))
                .filter(Boolean),
        );
        await expect(service.create(caller, input())).rejects.toBeInstanceOf(NotFoundException);
    });

    it("can propose a published-text change without Publish permission and never applies it", async () => {
        docs.get(sourceId).status = "published";
        const result = await service.create(caller, input());
        expect(result).toMatchObject({ impact: "published", applied: false });
        expect(docs.get(sourceId).title).toBe("Original title");
        expect(docs.get(sourceId).status).toBe("published");
    });

    it("flags source edits and parent revision changes as stale, including after service restart", async () => {
        const created = await service.create(caller, input());
        service = new EditorialProposalService(db, query);
        expect(await service.get(caller, created.id)).toMatchObject({ stale: false });
        docs.get("post-1")._rev = "2-parent";
        expect(await service.get(caller, created.id)).toMatchObject({ stale: true });
        docs.get("post-1")._rev = "1-parent";
        docs.get(sourceId).text = "<p>CMS edit</p>";
        expect(await service.get(caller, created.id)).toMatchObject({ stale: true });
    });

    it("does not expose a proposal from another provider or after permission loss", async () => {
        const created = await service.create(caller, input());
        await expect(
            service.get({ ...caller, providerId: "other-provider" }, created.id),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(
            (await service.list({ ...caller, providerId: "other-provider" }, 10)).proposals,
        ).toEqual([]);
        delete caller.user.accessMap["g1"][DocType.Language][AclPermission.Translate];
        await expect(service.get(caller, created.id)).rejects.toBeInstanceOf(NotFoundException);
        expect((await service.list(caller, 10)).proposals).toEqual([]);
    });

    it("requires original scopes even when current scopes allow a moved article", async () => {
        const created = await service.create(caller, input());
        caller.user.accessMap["g2"] = structuredClone(caller.user.accessMap["g1"]);
        docs.get("post-1").memberOf = ["g2"];
        delete caller.user.accessMap["g1"];
        await expect(service.get(caller, created.id)).rejects.toBeInstanceOf(NotFoundException);
    });

    it("pages both sides of a long single HTML block without losing text", async () => {
        const before = `<p>${"a".repeat(45_000)}</p>`;
        const after = `<p>${"b".repeat(63_000)}</p>`;
        docs.get(sourceId).text = before;
        const created = await service.create(caller, input({ text: after }));
        let original = "",
            proposed = "";
        for (let index = 0; index < 4; index++) {
            const page = await service.get(caller, created.id, index);
            expect(page.text.totalPages).toBe(4);
            expect(page.text.before.length).toBeLessThanOrEqual(20_000);
            expect(page.text.after.length).toBeLessThanOrEqual(20_000);
            original += page.text.before;
            proposed += page.text.after;
        }
        expect(original).toBe(before);
        expect(proposed).toBe(after);
        await expect(service.get(caller, created.id, 4)).rejects.toBeInstanceOf(
            BadRequestException,
        );
    });

    it("paginates tied timestamps past a hidden page and projects away the article bodies", async () => {
        for (const title of ["A", "B", "C"]) await service.create(caller, input({ title }));
        const proposals = [...docs.values()]
            .filter((doc) => doc.type === DocType.EditorialProposal)
            .sort((a, b) => (a._id < b._id ? 1 : -1));
        for (const p of proposals) p.createdTimeUtc = 1000;
        proposals[0].memberOf = ["hidden-group"];
        const first = await service.list(caller, 1);
        expect(first.proposals).toEqual([]);
        expect(first.next).toEqual({ ts: 1000, id: proposals[0]._id });
        const second = await service.list(caller, 1, first.next);
        const third = await service.list(caller, 1, second.next);
        expect([...second.proposals, ...third.proposals].map((p) => p.id)).toEqual(
            proposals.slice(1).map((p) => p._id),
        );
        expect(third.next).toBeUndefined();
        expect(db.executeFindQuery.mock.calls[0][0].fields).not.toContain("changes");
    });

    it("reports a storage outage without changing the article", async () => {
        db.insertDoc.mockRejectedValue(new Error("Unavailable"));
        await expect(service.create(caller, input())).rejects.toBeInstanceOf(
            ServiceUnavailableException,
        );
        expect(docs.get(sourceId).title).toBe("Original title");
    });

    it("cannot submit or approve a proposal through the ordinary change-request endpoint", async () => {
        const result = await validateChangeRequest(
            { doc: { _id: "attempt", type: DocType.EditorialProposal, status: "approved" } },
            [],
            db,
        );
        expect(result.validated).toBe(false);
        expect(result.error).toContain("Invalid document type");
        expect(db.insertDoc).not.toHaveBeenCalled();
    });

    describe("CMS review", () => {
        const cms = () => ({ ...caller, readOptions: {} });
        async function pending() {
            const created = await service.create(caller, input());
            return service.get(cms(), created.id);
        }

        it("applies an explicitly reviewed draft through the content pipeline once", async () => {
            const proposal = await pending();
            const result = await service.review(
                cms(),
                proposal.id,
                proposal.reviewVersion,
                "apply",
                "Checked the wording",
            );
            expect(result).toMatchObject({
                status: "applied",
                applied: true,
                stale: false,
                reviewedBy: "editor-1",
                reviewComment: "Checked the wording",
            });
            expect(docs.get(sourceId)).toMatchObject({
                title: "Proposed title",
                status: "draft",
                editorialApproval: { proposalId: proposal.id, reviewedBy: "editor-1" },
            });
            expect(processChangeRequest).toHaveBeenCalledWith(
                "editor-1",
                expect.anything(),
                caller.user.groups,
                db,
                expect.objectContaining({
                    expectedRevision: "1-source",
                    beforeCommit: expect.any(Function),
                }),
            );
            expect(
                (await service.review(cms(), proposal.id, proposal.reviewVersion, "apply")).applied,
            ).toBe(true);
            expect(processChangeRequest).toHaveBeenCalledTimes(1);
        });

        it("loads a complete comparison in one CMS request while retaining bounded MCP pages", async () => {
            docs.get(sourceId).text = `<p>${"a".repeat(45_000)}</p>`;
            const after = `<p>${"b".repeat(63_000)}</p>`;
            const created = await service.create(caller, input({ text: after }));
            const full = await service.get(cms(), created.id, 0, true);
            expect(full.text.totalPages).toBe(1);
            expect(full.text.after).toBe(after);
            expect((await service.get(caller, created.id)).text.after.length).toBe(20_000);
            await expect(service.get(caller, created.id, 0, true)).rejects.toBeInstanceOf(
                BadRequestException,
            );
        });

        it("requires a rejection reason and retains the original suggestion", async () => {
            const proposal = await pending();
            const before = structuredClone(docs.get(sourceId));
            await expect(
                service.review(cms(), proposal.id, proposal.reviewVersion, "reject"),
            ).rejects.toBeInstanceOf(BadRequestException);
            const result = await service.review(
                cms(),
                proposal.id,
                proposal.reviewVersion,
                "reject",
                "Keep the original title",
            );
            expect(result).toMatchObject({
                status: "rejected",
                applied: false,
                reviewComment: "Keep the original title",
            });
            expect(docs.get(sourceId)).toEqual(before);
            expect((await service.get(cms(), proposal.id)).changes.title.after).toBe(
                "Proposed title",
            );
            expect(processChangeRequest).not.toHaveBeenCalled();
        });

        it("refuses MCP approval, outdated sources, and missing Publish permission", async () => {
            const proposal = await pending();
            await expect(
                service.review(caller, proposal.id, proposal.reviewVersion, "apply"),
            ).rejects.toBeInstanceOf(ForbiddenException);
            docs.get(sourceId).title = "A newer edit";
            await expect(
                service.review(cms(), proposal.id, proposal.reviewVersion, "apply"),
            ).rejects.toBeInstanceOf(ConflictException);
            docs.get(sourceId).status = "published";
            const second = await pending();
            expect(second.canApply).toBe(false);
            await expect(
                service.review(cms(), second.id, second.reviewVersion, "apply"),
            ).rejects.toBeInstanceOf(ForbiddenException);
            expect(processChangeRequest).not.toHaveBeenCalled();
        });

        it("allows a publisher to apply an edit without changing publication state", async () => {
            docs.get(sourceId).status = "published";
            caller.user.accessMap["g1"][DocType.Post][AclPermission.Publish] = true;
            const proposal = await pending();
            expect(proposal.canApply).toBe(true);
            await service.review(cms(), proposal.id, proposal.reviewVersion, "apply");
            expect(docs.get(sourceId).status).toBe("published");
        });

        it("permits only one of two simultaneous review decisions", async () => {
            const proposal = await pending();
            const results = await Promise.allSettled([
                service.review(cms(), proposal.id, proposal.reviewVersion, "apply"),
                service.review(
                    cms(),
                    proposal.id,
                    proposal.reviewVersion,
                    "reject",
                    "Different decision",
                ),
            ]);
            expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
            expect(["applied", "rejected"]).toContain(docs.get(proposal.id).status);
        });

        it("recovers a saved edit after finalizing the proposal failed, preserving a later CMS edit", async () => {
            const proposal = await pending();
            const normalInsert = db.insertDoc.getMockImplementation();
            let fail = true;
            db.insertDoc.mockImplementation(async (doc) => {
                if (doc.status === "applied" && fail) {
                    fail = false;
                    throw new Error("DB disconnected");
                }
                return normalInsert(doc);
            });
            await expect(
                service.review(cms(), proposal.id, proposal.reviewVersion, "apply"),
            ).rejects.toBeInstanceOf(ServiceUnavailableException);
            expect(docs.get(proposal.id).status).toBe("applying");
            docs.get(sourceId).title = "Later CMS change";
            const current = await service.get(cms(), proposal.id);
            expect(current.canApply).toBe(true);
            const recovered = await service.review(
                cms(),
                proposal.id,
                current.reviewVersion,
                "apply",
            );
            expect(recovered.status).toBe("applied");
            expect(docs.get(sourceId).title).toBe("Later CMS change");
            expect(processChangeRequest).toHaveBeenCalledTimes(1);
        });

        it("keeps an uncertain pre-commit failure recoverable and never permits rejection mid-approval", async () => {
            const proposal = await pending();
            const normal = jest.mocked(processChangeRequest).getMockImplementation();
            jest.mocked(processChangeRequest).mockRejectedValueOnce(new Error("Connection lost"));
            await expect(
                service.review(cms(), proposal.id, proposal.reviewVersion, "apply"),
            ).rejects.toBeInstanceOf(ServiceUnavailableException);
            const current = await service.get(cms(), proposal.id);
            expect(current.status).toBe("applying");
            await expect(
                service.review(cms(), proposal.id, current.reviewVersion, "reject", "Stop"),
            ).rejects.toBeInstanceOf(ConflictException);
            jest.mocked(processChangeRequest).mockImplementation(normal);
            expect(
                (await service.review(cms(), proposal.id, current.reviewVersion, "apply")).applied,
            ).toBe(true);
        });

        it("does not overwrite an article edit made between review and conditional commit", async () => {
            const proposal = await pending();
            jest.mocked(processChangeRequest).mockImplementationOnce(
                async (_user, change, _groups, _db, options) => {
                    docs.get(sourceId).title = "Concurrent CMS edit";
                    docs.get(sourceId)._rev = "2-cms";
                    await options.beforeCommit(change.doc);
                    throw new Error("Should not reach the write");
                },
            );
            await expect(
                service.review(cms(), proposal.id, proposal.reviewVersion, "apply"),
            ).rejects.toBeInstanceOf(ConflictException);
            expect(docs.get(sourceId).title).toBe("Concurrent CMS edit");
            expect(docs.get(proposal.id).status).toBe("pending");
        });

        it("refuses processing that changes a field the editor was not asked to review", async () => {
            const proposal = await pending();
            jest.mocked(processChangeRequest).mockImplementationOnce(
                async (_user, change, _groups, _db, options) => {
                    await options.beforeCommit({ ...change.doc, summary: "An unreviewed change" });
                    throw new Error("Should not write this document");
                },
            );
            await expect(
                service.review(cms(), proposal.id, proposal.reviewVersion, "apply"),
            ).rejects.toBeInstanceOf(ConflictException);
            expect(docs.get(sourceId).title).toBe("Original title");
            expect(docs.get(proposal.id).status).toBe("pending");
        });
    });
});
