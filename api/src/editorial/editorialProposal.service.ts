import {
    BadRequestException,
    ConflictException,
    Injectable,
    NotFoundException,
    ServiceUnavailableException,
    ForbiddenException,
    HttpException,
    Optional,
} from "@nestjs/common";
import { createHash } from "crypto";
import { v5 as uuidv5 } from "uuid";
import * as z from "zod";
import { JwtUserDetails } from "../auth/authIdentity.service";
import { DbService } from "../db/db.service";
import { EditorialField, EditorialProposalDto } from "../dto/EditorialProposalDto";
import { AclPermission, DocType, PublishStatus } from "../enums";
import { QueryService } from "../endpoints/query.service";
import { ReadOptions, readPermission } from "../endpoints/readScope";
import { PermissionSystem } from "../permissions/permissions.service";
import { docVersion, hashJson } from "../mcp/mcpDocs";
import { sanitizeContentText } from "../util/sanitizeContentText";
import { processChangeRequest } from "../changeRequests/processChangeRequest";
import { ContentDto } from "../dto/ContentDto";
import { RegroupingProposalService } from "./regroupingProposal.service";

/** Strict patch shared by the tool and service; identity, dates and status are server-owned. */
export const editorialPatchSchema = z
    .object({
        title: z.string().trim().min(1).max(500).optional(),
        summary: z.string().max(5000).optional(),
        author: z.string().max(500).optional(),
        text: z.string().max(900_000).optional(),
        slug: z
            .string()
            .min(1)
            .max(500)
            .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
            .optional(),
        seoTitle: z.string().max(500).optional(),
        seoString: z.string().max(5000).optional(),
    })
    .strict()
    .refine(
        (patch) => Object.values(patch).some((value) => value !== undefined),
        "Include at least one changed field",
    );

export const proposalInputSchema = z
    .object({
        translationId: z.string().min(1).max(128),
        version: z.string().regex(/^[0-9a-f]{16}$/),
        reason: z.string().trim().min(1).max(2000),
        changes: editorialPatchSchema,
    })
    .strict();

/** The transport supplies a verified identity and read mode, never a client-selected owner. */
export type EditorialCaller = {
    user: JwtUserDetails;
    providerId: string;
    readOptions: ReadOptions;
};

const NOT_FOUND = "No proposal or editable article with that id, or you have no access to it";
const FIELDS: EditorialField[] = [
    "title",
    "summary",
    "author",
    "text",
    "slug",
    "seoTitle",
    "seoString",
];

/** Common-prefix/suffix estimate: conservative for multiple edits, linear in article length. */
function changedCharacters(before: string, after: string): number {
    let start = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) start++;
    let end = 0;
    while (
        end < before.length - start &&
        end < after.length - start &&
        before[before.length - end - 1] === after[after.length - end - 1]
    )
        end++;
    return Math.max(before.length, after.length) - start - end;
}

/** Stores proposals privately and applies CMS decisions through the normal content validators. */
@Injectable()
export class EditorialProposalService {
    constructor(
        private readonly db: DbService,
        private readonly query: QueryService,
        @Optional() private readonly regrouping?: RegroupingProposalService,
    ) {}

    private allowed(
        caller: EditorialCaller,
        groups: string[],
        type: DocType,
        permission: AclPermission,
    ) {
        const accessible = PermissionSystem.accessMapToGroups(
            caller.user.accessMap ?? new Map(),
            permission,
            [type],
        );
        return groups?.some((group) => (accessible[type] ?? []).includes(group)) === true;
    }

    /** Batch-load current permission scopes; no proposal can authorize itself via stored groups. */
    private async targets(caller: EditorialCaller, ids: string[]) {
        if (!caller.user.userId || caller.user.anonymous)
            return new Map<string, { doc: any; parent: any; language: any }>();
        const docs = await this.query.getReadableDocs(
            [...new Set(ids)],
            caller.user,
            caller.readOptions,
        );
        const content = docs.filter((doc) => doc.type === DocType.Content && !doc.deleteReq);
        const related = await this.query.getReadableDocs(
            [...new Set(content.flatMap((doc) => [doc.parentId, doc.language]))],
            caller.user,
            caller.readOptions,
        );
        const byId = new Map(related.map((doc) => [doc._id, doc]));
        const targets = new Map<string, { doc: any; parent: any; language: any }>();
        for (const doc of content) {
            const parent = byId.get(doc.parentId);
            const language = byId.get(doc.language);
            if (
                parent?.type !== DocType.Post ||
                parent.deleteReq ||
                language?.type !== DocType.Language ||
                language.deleteReq
            )
                continue;
            if (
                !this.allowed(caller, parent.memberOf, DocType.Post, AclPermission.Translate) ||
                !this.allowed(caller, language.memberOf, DocType.Language, AclPermission.Translate)
            )
                continue;
            targets.set(doc._id, { doc, parent, language });
        }
        return targets;
    }

    private fingerprint({ doc, parent, language }: { doc: any; parent: any; language: any }) {
        return hashJson({
            version: docVersion(doc),
            revision: doc._rev,
            parentRevision: parent._rev,
            parentVersion: docVersion(parent),
            parentId: doc.parentId,
            language: doc.language,
            memberOf: parent.memberOf,
            languageGroups: language.memberOf,
            localisedImage: doc.localisedImage,
            audio: doc.audio,
            video: doc.video,
            imageData: parent.imageData,
            media: parent.media,
        });
    }

    private visible(
        caller: EditorialCaller,
        proposal: EditorialProposalDto,
        target: { doc: any; parent: any; language: any } | undefined,
    ) {
        const read = readPermission(true, caller.readOptions);
        // Require both original and current scopes: moving an article must not expose its old text.
        return (
            proposal.type === DocType.EditorialProposal &&
            proposal.providerId === caller.providerId &&
            !!target &&
            target.doc.language === proposal.language &&
            this.allowed(caller, proposal.memberOf, DocType.Post, read) &&
            this.allowed(caller, proposal.memberOf, DocType.Post, AclPermission.Translate) &&
            this.allowed(caller, proposal.languageGroups, DocType.Language, read) &&
            this.allowed(caller, proposal.languageGroups, DocType.Language, AclPermission.Translate)
        );
    }

    /** Only allowlisted metadata leaves storage; long before/after bodies have a separate page. */
    private summary(
        proposal: EditorialProposalDto,
        target: { doc: any; parent: any; language: any },
    ) {
        const applied = proposal.status === "applied";
        const alreadyWritten = target.doc.editorialApproval?.proposalId === proposal._id;
        const stale =
            (proposal.status === "pending" || proposal.status === "applying") &&
            !alreadyWritten &&
            proposal.baseFingerprint !== this.fingerprint(target);
        return {
            id: proposal._id,
            status: proposal.status,
            targetId: proposal.targetId,
            parentId: proposal.parentId,
            language: proposal.language,
            createdBy: proposal.createdBy,
            createdTimeUtc: proposal.createdTimeUtc,
            reason: proposal.reason,
            baseVersion: proposal.baseVersion,
            changedFields: proposal.changedFields,
            changedCharacters: proposal.changedCharacters,
            impact: proposal.impact,
            title: String(target.doc.title ?? "Untitled article").slice(0, 500),
            postType: target.parent.postType,
            languageCode: target.language.languageCode,
            languageName: target.language.name,
            reviewVersion: hashJson({
                revision: proposal._rev,
                status: proposal.status,
                requestHash: proposal.requestHash,
            }),
            reviewedBy: proposal.reviewedBy,
            reviewedTimeUtc: proposal.reviewedTimeUtc,
            reviewComment: proposal.reviewComment,
            stale,
            applied,
            nextStep: applied
                ? "The approved edit has been applied."
                : proposal.status === "rejected"
                  ? "The proposal was rejected; no edit was applied."
                  : proposal.status === "applying"
                    ? "Approval is in progress. Reload or retry the approval to confirm its outcome."
                    : "Review this proposal in the CMS to approve and apply it, or reject it.",
        };
    }

    private reviewAccess(
        caller: EditorialCaller,
        proposal: EditorialProposalDto,
        target: { doc: any; parent: any; language: any },
    ) {
        const stale = proposal.baseFingerprint !== this.fingerprint(target);
        const written = target.doc.editorialApproval?.proposalId === proposal._id;
        const canPublish =
            target.doc.status !== PublishStatus.Published ||
            this.allowed(caller, target.parent.memberOf, DocType.Post, AclPermission.Publish);
        const cms = !caller.readOptions.mcp;
        return {
            canApply:
                cms &&
                canPublish &&
                ((proposal.status === "pending" && !stale) ||
                    (proposal.status === "applying" &&
                        (written || proposal.reviewedBy === caller.user.userId))),
            canReject: cms && proposal.status === "pending",
        };
    }

    async create(caller: EditorialCaller, input: z.infer<typeof proposalInputSchema>) {
        if (!caller.user.userId)
            throw new BadRequestException(
                "Your login must be linked to a Luminary user to submit proposals",
            );
        const parsed = proposalInputSchema.safeParse(input);
        if (!parsed.success)
            throw new BadRequestException(
                "Invalid proposal: supply a current version, a reason, and supported translation fields only",
            );
        const args = parsed.data;
        const target = (await this.targets(caller, [args.translationId])).get(args.translationId);
        if (!target) throw new NotFoundException(NOT_FOUND);
        const { doc, parent, language } = target;
        if ((doc.text?.length ?? 0) > 900_000)
            throw new BadRequestException(
                "This article exceeds the proposal text-size limit. Review it in the CMS.",
            );
        if (docVersion(doc) !== args.version)
            throw new ConflictException(
                "The article changed since you fetched it. Fetch it again and prepare a new proposal; nothing was changed.",
            );
        const changes: EditorialProposalDto["changes"] = {};
        let size = 0;
        for (const field of FIELDS) {
            const value = args.changes[field];
            if (value === undefined) continue;
            const after = field === "text" ? sanitizeContentText(value) : value;
            if (field === "text" && after.length > 900_000)
                throw new BadRequestException(
                    "The proposed text exceeds the size limit after sanitizing. Review it in the CMS.",
                );
            const before = doc[field] ?? null;
            if (before === after) continue;
            changes[field] = { before, after };
            size += changedCharacters(before ?? "", after);
        }
        if (!Object.keys(changes).length)
            throw new BadRequestException(
                "The proposal contains no changes after sanitizing the text",
            );
        const baseFingerprint = this.fingerprint(target);
        const requestHash = createHash("sha256")
            .update(
                JSON.stringify({
                    providerId: caller.providerId,
                    createdBy: caller.user.userId,
                    targetId: doc._id,
                    baseFingerprint,
                    changes,
                    reason: args.reason,
                }),
            )
            .digest("hex");
        const id = uuidv5(requestHash, uuidv5.URL);
        const proposal: EditorialProposalDto = {
            _id: id,
            type: DocType.EditorialProposal,
            providerId: caller.providerId,
            createdBy: caller.user.userId,
            createdTimeUtc: Date.now(),
            updatedTimeUtc: Date.now(),
            status: "pending",
            targetId: doc._id,
            parentId: parent._id,
            language: language._id,
            memberOf: [...parent.memberOf],
            languageGroups: [...language.memberOf],
            baseVersion: args.version,
            baseFingerprint,
            requestHash,
            reason: args.reason,
            changes,
            changedFields: FIELDS.filter((field) => changes[field] !== undefined),
            changedCharacters: size,
            impact: doc.status === PublishStatus.Published ? "published" : "draft",
        };
        const existing = (await this.db.getDoc(id)).docs?.[0] as EditorialProposalDto;
        if (existing) {
            if (existing.type !== DocType.EditorialProposal || existing.requestHash !== requestHash)
                throw new ConflictException(
                    "The proposal could not be stored safely; nothing was changed",
                );
            return { ...this.summary(existing, target), duplicate: true };
        }
        try {
            // No conflict retry: insertDoc's normal retry overwrites the latest revision.
            // An identical racing request must return the original proposal, never replace it.
            await this.db.insertDoc(proposal, 0);
        } catch {
            const raced = (await this.db.getDoc(id)).docs?.[0] as EditorialProposalDto;
            if (raced?.type === DocType.EditorialProposal && raced.requestHash === requestHash)
                return { ...this.summary(raced, target), duplicate: true };
            throw new ServiceUnavailableException(
                "The proposal could not be saved. Retry the same request; the article was not changed.",
            );
        }
        return { ...this.summary(proposal, target), duplicate: false };
    }

    async get(caller: EditorialCaller, id: string, textPage = 0, fullText = false) {
        if (fullText && (caller.readOptions.mcp || textPage !== 0))
            throw new BadRequestException(
                "Complete proposal text is available only for CMS review",
            );
        if (!Number.isInteger(textPage) || textPage < 0)
            throw new BadRequestException("Invalid text page");
        const proposal = (await this.db.getDoc(id)).docs?.[0] as EditorialProposalDto;
        if (
            proposal?.type !== DocType.EditorialProposal ||
            proposal.providerId !== caller.providerId
        )
            throw new NotFoundException(NOT_FOUND);
        if (proposal.kind === "regroup_translation") {
            if (!this.regrouping)
                throw new ServiceUnavailableException("Regrouping is unavailable");
            if (textPage !== 0)
                throw new BadRequestException("Regrouping proposals have no text pages");
            return this.regrouping.describe(caller, proposal);
        }
        const target = (await this.targets(caller, [proposal.targetId])).get(proposal.targetId);
        if (!this.visible(caller, proposal, target)) throw new NotFoundException(NOT_FOUND);
        const fields = { ...proposal.changes };
        delete fields.text;
        const text = proposal.changes.text;
        // Fixed character slices bound even a single huge HTML paragraph; pages are HTML fragments.
        // The CMS compares the full body. Read it once instead of reloading both
        // large documents from CouchDB for every MCP-sized text page.
        const pageSize = fullText
            ? Math.max(1, text?.before?.length ?? 0, text?.after.length ?? 0)
            : 20_000;
        const pages = text
            ? Math.max(
                  1,
                  Math.ceil(Math.max(text.before?.length ?? 0, text.after.length) / pageSize),
              )
            : 0;
        if (textPage >= Math.max(1, pages))
            throw new BadRequestException("That proposal text page does not exist");
        return {
            ...this.summary(proposal, target),
            ...this.reviewAccess(caller, proposal, target),
            changes: fields,
            ...(text
                ? {
                      text: {
                          page: textPage,
                          totalPages: pages,
                          format: "html-fragment",
                          before:
                              text.before === null
                                  ? null
                                  : text.before.slice(
                                        textPage * pageSize,
                                        (textPage + 1) * pageSize,
                                    ),
                          after: text.after.slice(textPage * pageSize, (textPage + 1) * pageSize),
                      },
                  }
                : {}),
        };
    }

    async list(caller: EditorialCaller, limit: number, after?: { ts: number; id: string }) {
        if (!Number.isInteger(limit) || limit < 1 || limit > 20)
            throw new BadRequestException("Invalid proposal page size");
        const result = await this.db.executeFindQuery({
            selector: {
                type: DocType.EditorialProposal,
                providerId: caller.providerId,
                createdTimeUtc: { $gte: 0 },
                ...(after
                    ? {
                          $or: [
                              { createdTimeUtc: { $lt: after.ts } },
                              { createdTimeUtc: after.ts, _id: { $lt: after.id } },
                          ],
                      }
                    : {}),
            },
            use_index: "editorial-proposal-index",
            sort: [{ providerId: "desc" }, { createdTimeUtc: "desc" }, { _id: "desc" }],
            fields: [
                "_id",
                "type",
                "providerId",
                "createdBy",
                "createdTimeUtc",
                "status",
                "targetId",
                "parentId",
                "language",
                "memberOf",
                "languageGroups",
                "baseVersion",
                "baseFingerprint",
                "reason",
                "changedFields",
                "changedCharacters",
                "impact",
                "reviewedBy",
                "reviewedTimeUtc",
                "reviewComment",
                "_rev",
                "requestHash",
                "kind",
                "regroup",
            ],
            limit: limit + 1,
        });
        const page = (result.docs ?? []).slice(0, limit) as EditorialProposalDto[];
        const targets = await this.targets(
            caller,
            page.map((proposal) => proposal.targetId),
        );
        const summaries = await Promise.all(
            page.map(async (proposal) => {
                if (proposal.kind === "regroup_translation") {
                    if (!this.regrouping) return undefined;
                    try {
                        return await this.regrouping.describe(caller, proposal, false);
                    } catch (error) {
                        if (error instanceof NotFoundException) return undefined;
                        throw error;
                    }
                }
                return this.visible(caller, proposal, targets.get(proposal.targetId))
                    ? this.summary(proposal, targets.get(proposal.targetId))
                    : undefined;
            }),
        );
        const last = page.at(-1);
        return {
            proposals: summaries.filter(Boolean),
            // Advance on the raw page even when permission filtering hides every result.
            next:
                result.docs.length > limit && last
                    ? { ts: last.createdTimeUtc, id: last._id }
                    : undefined,
        };
    }

    /** Conditional state write: simultaneous reviewers cannot replace each other's decisions. */
    private async state(proposal: EditorialProposalDto, patch: Partial<EditorialProposalDto>) {
        const next = { ...proposal, ...patch, updatedTimeUtc: Date.now() };
        let result;
        try {
            result = await this.db.insertDoc(next, 0);
        } catch (error) {
            if (error instanceof ConflictException) throw error;
            throw new ServiceUnavailableException(
                "The review decision could not be confirmed. Reload the proposal before retrying.",
            );
        }
        if (!result.ok)
            throw new ServiceUnavailableException(
                "The review decision could not be saved. Reload before trying again.",
            );
        next._rev = result.rev;
        return next;
    }

    /** CMS-only decision. MCP can submit and inspect proposals but cannot invoke this operation. */
    async review(
        caller: EditorialCaller,
        id: string,
        version: string,
        decision: "apply" | "reject",
        comment = "",
        confirmSourceRemoval = false,
    ) {
        if (
            !["apply", "reject"].includes(decision) ||
            typeof comment !== "string" ||
            comment.length > 2000
        )
            throw new BadRequestException("Invalid review decision or comment");
        if (caller.readOptions.mcp || !caller.user.userId || caller.user.anonymous)
            throw new ForbiddenException("Sign in to the CMS to review proposals");
        let proposal = (await this.db.getDoc(id)).docs?.[0] as EditorialProposalDto;
        if (
            proposal?.type !== DocType.EditorialProposal ||
            proposal.providerId !== caller.providerId
        )
            throw new NotFoundException(NOT_FOUND);
        if (proposal.kind === "regroup_translation") {
            if (!this.regrouping)
                throw new ServiceUnavailableException("Regrouping is unavailable");
            return this.regrouping.review(
                caller,
                proposal,
                version,
                decision,
                comment,
                confirmSourceRemoval,
            );
        }
        let target = (await this.targets(caller, [proposal.targetId])).get(proposal.targetId);
        if (!this.visible(caller, proposal, target)) throw new NotFoundException(NOT_FOUND);
        if (proposal.status === "applied" && decision === "apply")
            return this.summary(proposal, target);
        if (proposal.status === "rejected" && decision === "reject")
            return this.summary(proposal, target);
        if (this.summary(proposal, target).reviewVersion !== version)
            throw new ConflictException(
                "Another editor changed this proposal. Reload it before reviewing.",
            );
        if (decision === "reject") {
            if (target.doc.editorialApproval?.proposalId === id)
                throw new ConflictException(
                    "This edit has already been saved. Reload and finish its approval instead of rejecting it.",
                );
            if (!this.reviewAccess(caller, proposal, target).canReject)
                throw new ConflictException("This proposal can no longer be rejected");
            if (!comment.trim())
                throw new BadRequestException("Give a reason for rejecting the proposal");
            proposal = await this.state(proposal, {
                status: "rejected",
                reviewedBy: caller.user.userId,
                reviewedTimeUtc: Date.now(),
                reviewComment: comment.trim(),
            });
            return this.summary(proposal, target);
        }
        if (
            target.doc.status === PublishStatus.Published &&
            !this.allowed(caller, target.parent.memberOf, DocType.Post, AclPermission.Publish)
        )
            throw new ForbiddenException(
                "Publish permission is required to apply edits to published articles",
            );
        if (!this.reviewAccess(caller, proposal, target).canApply)
            throw new ConflictException(
                "This proposal is outdated, already reviewed, or you lack Publish permission. Reload it and check your permissions.",
            );
        // A prior approval receipt stays on normal CMS saves until the proposal is finalized.
        // Do not replace it with another proposal while an earlier outcome is unresolved.
        const receipt = target.doc.editorialApproval as ContentDto["editorialApproval"];
        if (receipt && receipt.proposalId !== id) {
            const prior = (await this.db.getDoc(receipt.proposalId))
                .docs?.[0] as EditorialProposalDto;
            if (prior?.status === "applying")
                throw new ConflictException(
                    "Finish the earlier proposal approval for this article before applying another one",
                );
        }
        if (proposal.status === "pending")
            proposal = await this.state(proposal, {
                status: "applying",
                reviewedBy: caller.user.userId,
                reviewedTimeUtc: Date.now(),
                reviewComment: comment.trim(),
            });
        const finish = async () => {
            const fresh = (await this.db.getDoc(proposal.targetId)).docs?.[0] as ContentDto;
            if (fresh?.editorialApproval?.proposalId !== id) return undefined;
            const current = (await this.db.getDoc(id)).docs?.[0] as EditorialProposalDto;
            if (current.status !== "applied")
                proposal = await this.state(current, {
                    status: "applied",
                    reviewedBy: fresh.editorialApproval.reviewedBy,
                    reviewedTimeUtc: fresh.editorialApproval.reviewedTimeUtc,
                });
            else proposal = current;
            target = (await this.targets(caller, [proposal.targetId])).get(proposal.targetId);
            if (!this.visible(caller, proposal, target)) throw new NotFoundException(NOT_FOUND);
            return this.summary(proposal, target);
        };
        const recovered = await finish();
        if (recovered) return recovered;
        if (proposal.baseFingerprint !== this.fingerprint(target)) {
            await this.state(proposal, {
                status: "pending",
                reviewedBy: undefined,
                reviewedTimeUtc: undefined,
                reviewComment: undefined,
            });
            throw new ConflictException(
                "The article changed during review. Prepare a new proposal; this edit was not applied.",
            );
        }
        try {
            const updated = { ...target.doc };
            for (const field of proposal.changedFields)
                updated[field] = proposal.changes[field].after;
            await processChangeRequest(
                caller.user.userId,
                { doc: updated, apiVersion: "0.0.0" },
                caller.user.groups,
                this.db,
                {
                    expectedRevision: target.doc._rev,
                    receipt: {
                        proposalId: id,
                        reviewedBy: proposal.reviewedBy,
                        reviewedTimeUtc: proposal.reviewedTimeUtc,
                    },
                    beforeCommit: async (prepared) => {
                        const currentProposal = (await this.db.getDoc(id))
                            .docs?.[0] as EditorialProposalDto;
                        if (
                            currentProposal?.status !== "applying" ||
                            currentProposal._rev !== proposal._rev
                        )
                            throw new ConflictException(
                                "The proposal decision changed while saving. Reload it before trying again.",
                            );
                        const current = (await this.targets(caller, [proposal.targetId])).get(
                            proposal.targetId,
                        );
                        if (
                            !current ||
                            !this.visible(caller, proposal, current) ||
                            this.fingerprint(current) !== proposal.baseFingerprint ||
                            prepared.status !== current.doc.status ||
                            prepared.slug !== updated.slug ||
                            prepared.parentId !== current.doc.parentId ||
                            prepared.language !== current.doc.language ||
                            prepared.publishDate !== current.doc.publishDate ||
                            prepared.expiryDate !== current.doc.expiryDate
                        )
                            throw new ConflictException(
                                "The article or its publication settings changed during review. Reload and prepare a new proposal.",
                            );
                        if (
                            current.doc.status === PublishStatus.Published &&
                            !this.allowed(
                                caller,
                                current.parent.memberOf,
                                DocType.Post,
                                AclPermission.Publish,
                            )
                        )
                            throw new ForbiddenException(
                                "Publish permission is required to apply edits to published articles",
                            );
                        if (FIELDS.some((field) => prepared[field] !== updated[field]))
                            throw new ConflictException(
                                "Saving would change additional article fields. Review those edits in the CMS or include them in a new proposal.",
                            );
                    },
                },
            );
        } catch (error) {
            const completed = await finish();
            if (completed)
                return {
                    ...completed,
                    warning: "The edit was applied; check the article for any follow-up messages.",
                };
            if (error instanceof HttpException && error.getStatus() < 500) {
                await this.state(proposal, {
                    status: "pending",
                    reviewedBy: undefined,
                    reviewedTimeUtc: undefined,
                    reviewComment: undefined,
                });
                throw error;
            }
            throw new ServiceUnavailableException(
                "Approval was interrupted. Reload and retry approval to confirm the outcome; do not submit the edit again.",
            );
        }
        const completed = await finish();
        if (!completed)
            throw new ServiceUnavailableException(
                "The approval outcome could not be confirmed. Reload and retry approval.",
            );
        return completed;
    }
}
