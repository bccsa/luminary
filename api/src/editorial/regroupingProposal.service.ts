import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Injectable,
    NotFoundException,
    ServiceUnavailableException,
} from "@nestjs/common";
import { createHash } from "crypto";
import { v5 as uuidv5 } from "uuid";
import { instanceToPlain } from "class-transformer";
import * as z from "zod";
import { DbService } from "../db/db.service";
import { EditorialProposalDto, RegroupArticleSettings } from "../dto/EditorialProposalDto";
import { ContentDto } from "../dto/ContentDto";
import { AclPermission, DeleteReason, DocType, PublishStatus, SidecarType } from "../enums";
import { QueryService } from "../endpoints/query.service";
import { readPermission } from "../endpoints/readScope";
import { PermissionSystem } from "../permissions/permissions.service";
import { docVersion, hashJson } from "../mcp/mcpDocs";
import type { EditorialCaller } from "./editorialProposal.service";
import { validateChangeRequest } from "../changeRequests/validateChangeRequest";
import processContentDto from "../changeRequests/documentProcessing/processContentDto";
import {
    ArticleMutationUnavailable,
    retireArticle,
    withArticleMutationLocks,
} from "./articleMutationLock";
import { maskKeyHex } from "../util/maskKey";

export const regroupInputSchema = z
    .object({
        translationId: z.string().min(1).max(128),
        version: z.string().regex(/^[a-f0-9]{16}$/),
        destinationArticleId: z.string().min(1).max(128),
        destinationVersion: z.string().regex(/^[a-f0-9]{16}$/),
        referenceTranslationId: z.string().min(1).max(128),
        referenceVersion: z.string().regex(/^[a-f0-9]{16}$/),
        reason: z.string().trim().min(1).max(2000),
        deleteEmptySource: z.boolean().default(false),
    })
    .strict();

type Child = {
    id: string;
    revision: string;
    language: string;
    status: string;
    title: string;
    previousParentIds?: string[];
};
type Context = {
    doc: any;
    source: any;
    destination: any;
    reference: any;
    language: any;
    referenceLanguage: any;
    children: Child[];
    sourceChildren: Child[];
    destinationChildren: Child[];
    languages: Map<string, any>;
    moved: boolean;
    keys: any[];
};
const HIDDEN = "No regrouping proposal or article with that id, or you have no access to it";
const settings = (parent: any): RegroupArticleSettings => ({
    id: parent._id,
    groups: [...parent.memberOf],
    tags: [...(parent.tags ?? [])],
    layout: {
        postType: parent.postType,
        verticalTiles: parent.useVerticalTileLayout === true,
        showPublicationDate: parent.publishDateVisible === true,
        comingSoon: parent.showComingSoon === true,
        alwaysOffline: parent.alwaysOffline === true,
        linkedDates: parent.linkDates === true,
        authorType: parent.authorType ?? "person",
        hasImage: !!parent.imageData?.fileCollections?.length,
        hasMedia: !!parent.media?.hlsUrl,
    },
});

/** Dedicated structural operation: it never exposes a generic move or delete MCP action. */
@Injectable()
export class RegroupingProposalService {
    constructor(
        private readonly db: DbService,
        private readonly query: QueryService,
    ) {}

    private allowed(
        caller: EditorialCaller,
        groups: string[],
        type: DocType,
        permission: AclPermission,
        all = false,
    ) {
        const available =
            PermissionSystem.accessMapToGroups(caller.user.accessMap ?? new Map(), permission, [
                type,
            ])[type] ?? [];
        return (
            !!groups?.length &&
            (all
                ? groups.every((id) => available.includes(id))
                : groups.some((id) => available.includes(id)))
        );
    }

    private async context(
        caller: EditorialCaller,
        proposal: EditorialProposalDto,
        complete = true,
    ): Promise<Context> {
        const plan = proposal.regroup;
        if (
            !caller.user.userId ||
            caller.user.anonymous ||
            proposal.providerId !== caller.providerId ||
            !plan
        )
            throw new NotFoundException(HIDDEN);
        const read = readPermission(true, caller.readOptions);
        for (const groups of [proposal.memberOf, plan.destination.groups])
            if (
                !this.allowed(caller, groups, DocType.Post, read) ||
                !this.allowed(caller, groups, DocType.Post, AclPermission.Translate)
            )
                throw new NotFoundException(HIDDEN);
        for (const groups of [proposal.languageGroups, plan.referenceGroups])
            if (
                !this.allowed(caller, groups, DocType.Language, read) ||
                !this.allowed(caller, groups, DocType.Language, AclPermission.Translate)
            )
                throw new NotFoundException(HIDDEN);
        const docs = await this.query.getReadableDocs(
            [
                proposal.targetId,
                proposal.parentId,
                plan.destinationId,
                plan.referenceId,
                proposal.language,
                plan.referenceLanguage,
            ],
            caller.user,
            caller.readOptions,
        );
        const byId = new Map(docs.map((doc) => [doc._id, doc]));
        const doc = byId.get(proposal.targetId),
            source = byId.get(proposal.parentId),
            destination = byId.get(plan.destinationId),
            reference = byId.get(plan.referenceId);
        const language = byId.get(proposal.language),
            referenceLanguage = byId.get(plan.referenceLanguage);
        const moved =
            doc?.parentId === plan.destinationId &&
            doc?.editorialApproval?.proposalId === proposal._id;
        if (
            doc?.type !== DocType.Content ||
            doc.deleteReq ||
            doc.language !== proposal.language ||
            ![proposal.parentId, plan.destinationId].includes(doc.parentId) ||
            destination?.type !== DocType.Post ||
            destination.deleteReq ||
            (!moved && (reference?.type !== DocType.Content || reference.deleteReq)) ||
            language?.type !== DocType.Language ||
            referenceLanguage?.type !== DocType.Language ||
            (!source && !moved) ||
            (source && (source.type !== DocType.Post || source.deleteReq))
        )
            throw new NotFoundException(HIDDEN);
        for (const lang of [language, referenceLanguage])
            if (!this.allowed(caller, lang.memberOf, DocType.Language, AclPermission.Translate))
                throw new NotFoundException(HIDDEN);
        for (const parent of [source, destination].filter(Boolean))
            if (
                !this.allowed(caller, parent.memberOf, DocType.Post, read) ||
                !this.allowed(caller, parent.memberOf, DocType.Post, AclPermission.Translate)
            )
                throw new NotFoundException(HIDDEN);
        const inspectChildren = complete && ["pending", "applying"].includes(proposal.status);
        const sourceChildren =
            inspectChildren && source ? await this.db.getArticleChildren(source._id) : [];
        const destinationChildren = inspectChildren
            ? await this.db.getArticleChildren(destination._id)
            : [];
        if (sourceChildren.length > 100 || destinationChildren.length > 100)
            throw new BadRequestException(
                "These articles exceed the 100-translations-per-article regrouping limit. Review them in the CMS.",
            );
        const children = [...sourceChildren, ...destinationChildren];
        const languageDocs = await this.query.getReadableDocs(
            [
                ...new Set([
                    proposal.language,
                    plan.referenceLanguage,
                    ...children.map((child) => child.language),
                ]),
            ],
            caller.user,
            caller.readOptions,
        );
        const languages = new Map(
            languageDocs
                .filter((lang) => lang.type === DocType.Language)
                .map((lang) => [lang._id, lang]),
        );
        for (const child of children) {
            const lang = languages.get(child.language);
            if (
                !lang ||
                !this.allowed(caller, lang.memberOf, DocType.Language, AclPermission.Translate)
            )
                throw new NotFoundException(HIDDEN);
        }
        const keys =
            inspectChildren && !moved && (source?.media?.hlsKey_id || destination.media?.hlsKey_id)
                ? (
                      await this.db.getDocs(
                          [
                              `sidecar-${proposal.parentId}-hlsEncryptionKey`,
                              `sidecar-${destination._id}-hlsEncryptionKey`,
                          ],
                          [DocType.Sidecar],
                      )
                  ).docs
                : [];
        return {
            doc,
            source,
            destination,
            reference: reference ?? { _id: plan.referenceId },
            language,
            referenceLanguage,
            children,
            sourceChildren,
            destinationChildren,
            languages,
            moved,
            keys,
        };
    }

    private fingerprint(context: Context) {
        return hashJson({
            source: context.source?._rev,
            destination: context.destination._rev,
            translation: context.doc._rev,
            reference: context.reference._rev,
            sourceChildren: [...context.sourceChildren].sort((a, b) => a.id.localeCompare(b.id)),
            destinationChildren: [...context.destinationChildren].sort((a, b) =>
                a.id.localeCompare(b.id),
            ),
            languages: [...context.languages.values()]
                .map((lang) => [lang._id, lang._rev, lang.memberOf])
                .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
            keys: context.keys
                .map((key) => [key._id, key._rev])
                .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
        });
    }

    private verify(context: Context) {
        const { source, destination, reference, referenceLanguage, doc, moved } = context;
        if (source && source._id === destination._id)
            throw new BadRequestException("Choose a different destination article");
        if (source && source.postType !== destination.postType)
            throw new BadRequestException(
                "The source and destination must have the same article type",
            );
        if (
            !/^(en|eng)$/i.test(referenceLanguage.languageCode) ||
            reference.parentId !== destination._id ||
            reference.language !== referenceLanguage._id
        )
            throw new BadRequestException(
                "Select the English translation attached to the destination article",
            );
        if (!moved && doc.parentId !== source?._id)
            throw new ConflictException(
                "The translation has moved since this proposal was prepared",
            );
        if (
            !moved &&
            context.sourceChildren.some((child) =>
                /^(en|eng)$/i.test(context.languages.get(child.language)?.languageCode),
            )
        )
            throw new BadRequestException(
                "The source already has an English translation. This workflow is for orphaned translations.",
            );
        for (const children of [context.sourceChildren, context.destinationChildren]) {
            const languages = children.map((child) => child.language);
            if (new Set(languages).size !== languages.length)
                throw new ConflictException(
                    "An article has duplicate translations in one language. Resolve those before regrouping.",
                );
        }
        if (
            context.destinationChildren.some(
                (child) => child.language === doc.language && child.id !== doc._id,
            )
        )
            throw new ConflictException(
                "The destination already has a translation in this language",
            );
        if (context.destinationChildren.filter((child) => child.id === reference._id).length !== 1)
            throw new ConflictException(
                "The English reference is no longer attached to the destination",
            );
        if (source) {
            const media = (parent: any) =>
                parent.media
                    ? {
                          hlsUrl: parent.media.hlsUrl,
                          bucket: parent.mediaBucketId ?? null,
                          encrypted: !!parent.media.hlsKey_id,
                      }
                    : null;
            if (hashJson(media(source)) !== hashJson(media(destination)))
                throw new ConflictException(
                    "The articles have different shared media or media buckets. Align their media in the CMS before regrouping so playback is preserved.",
                );
            if (source.media?.hlsKey_id) {
                const key = (parent: any) => {
                    const stored = context.keys.find(
                        (item) => item._id === `sidecar-${parent._id}-hlsEncryptionKey`,
                    );
                    try {
                        return stored?.data?.maskedKeyHex
                            ? maskKeyHex(stored._id, stored.data.maskedKeyHex)
                            : undefined;
                    } catch {
                        return undefined;
                    }
                };
                const sourceKey = key(source),
                    destinationKey = key(destination);
                if (!sourceKey || sourceKey !== destinationKey)
                    throw new ConflictException(
                        "The shared media encryption keys do not match or are unavailable. Resolve this in the CMS before regrouping.",
                    );
            }
            if (
                doc.localisedImage &&
                (hashJson(source.imageData ?? null) !== hashJson(destination.imageData ?? null) ||
                    source.imageBucketId !== destination.imageBucketId)
            )
                throw new ConflictException(
                    "The localized image depends on different article images or storage. Resolve it in the CMS before regrouping.",
                );
        }
    }

    private applyPermission(
        caller: EditorialCaller,
        proposal: EditorialProposalDto,
        context: Context,
    ) {
        caller = {
            ...caller,
            user: { ...caller.user, accessMap: PermissionSystem.getAccessMap(caller.user.groups) },
        };
        const sourceGroups = context.source?.memberOf ?? proposal.memberOf,
            destinationGroups = context.destination.memberOf;
        for (const groups of [sourceGroups, destinationGroups])
            if (
                !this.allowed(caller, groups, DocType.Post, AclPermission.Edit, true) ||
                !this.allowed(caller, groups, DocType.Post, AclPermission.Translate) ||
                !this.allowed(
                    caller,
                    groups,
                    DocType.Post,
                    readPermission(true, caller.readOptions),
                )
            )
                return false;
        for (const language of context.languages.values())
            if (
                !this.allowed(
                    caller,
                    language.memberOf,
                    DocType.Language,
                    AclPermission.Translate,
                ) ||
                !this.allowed(
                    caller,
                    language.memberOf,
                    DocType.Language,
                    readPermission(true, caller.readOptions),
                )
            )
                return false;
        if (hashJson([...sourceGroups].sort()) !== hashJson([...destinationGroups].sort()))
            for (const groups of [sourceGroups, destinationGroups])
                if (!this.allowed(caller, groups, DocType.Group, AclPermission.Assign, true))
                    return false;
        if (
            context.doc.status === PublishStatus.Published ||
            context.children.some((child) => child.status === PublishStatus.Published)
        )
            for (const groups of [sourceGroups, destinationGroups])
                if (!this.allowed(caller, groups, DocType.Post, AclPermission.Publish))
                    return false;
        if (
            proposal.regroup.deleteEmptySource &&
            !this.allowed(caller, sourceGroups, DocType.Post, AclPermission.Delete, true)
        )
            return false;
        return true;
    }

    private summary(
        caller: EditorialCaller,
        proposal: EditorialProposalDto,
        context: Context,
        complete: boolean,
    ) {
        const publicPlan = { ...proposal.regroup };
        delete publicPlan.sourceRevision;
        const stale =
            proposal.status === "pending" &&
            (complete
                ? this.fingerprint(context) !== proposal.baseFingerprint
                : docVersion(context.doc) !== proposal.baseVersion ||
                  (context.source && context.source._rev !== proposal.regroup.sourceRevision));
        return {
            id: proposal._id,
            kind: "regroup_translation" as const,
            regroup: publicPlan,
            status: proposal.status,
            targetId: proposal.targetId,
            parentId: context.doc.parentId,
            language: proposal.language,
            title: String(context.doc.title ?? "Untitled translation").slice(0, 500),
            postType: context.destination.postType,
            languageCode: context.language.languageCode,
            languageName: context.language.name,
            createdBy: proposal.createdBy,
            createdTimeUtc: proposal.createdTimeUtc,
            reason: proposal.reason,
            baseVersion: proposal.baseVersion,
            changedFields: [],
            changedCharacters: 0,
            impact: proposal.impact,
            reviewVersion: hashJson({
                revision: proposal._rev,
                status: proposal.status,
                requestHash: proposal.requestHash,
            }),
            reviewedBy: proposal.reviewedBy,
            reviewedTimeUtc: proposal.reviewedTimeUtc,
            reviewComment: proposal.reviewComment,
            stale,
            applied: proposal.status === "applied",
            canReject: !caller.readOptions.mcp && proposal.status === "pending" && !context.moved,
            canApply:
                !caller.readOptions.mcp &&
                !stale &&
                ["pending", "applying"].includes(proposal.status) &&
                this.applyPermission(caller, proposal, context),
            nextStep:
                proposal.status === "applied"
                    ? `The translation was regrouped. ${proposal.regroup.cleanupReason ?? ""}`
                    : proposal.status === "rejected"
                      ? "The regrouping proposal was rejected; no move was applied."
                      : "Review the source, English reference, inherited settings and cleanup request in the CMS.",
        };
    }

    async describe(caller: EditorialCaller, proposal: EditorialProposalDto, complete = true) {
        return {
            ...this.summary(
                caller,
                proposal,
                await this.context(caller, proposal, complete),
                complete,
            ),
            changes: {} as EditorialProposalDto["changes"],
            text: undefined as
                | {
                      page: number;
                      totalPages: number;
                      format: "html-fragment";
                      before: string | null;
                      after: string;
                  }
                | undefined,
        };
    }

    async create(caller: EditorialCaller, input: z.infer<typeof regroupInputSchema>) {
        const parsed = regroupInputSchema.safeParse(input);
        if (!parsed.success || !caller.user.userId || caller.user.anonymous)
            throw new BadRequestException(
                "A linked editor, current article versions and a regrouping reason are required",
            );
        const args = parsed.data;
        const docs = await this.query.getReadableDocs(
            [args.translationId, args.destinationArticleId, args.referenceTranslationId],
            caller.user,
            caller.readOptions,
        );
        const doc = docs.find((item) => item._id === args.translationId),
            destination = docs.find((item) => item._id === args.destinationArticleId),
            reference = docs.find((item) => item._id === args.referenceTranslationId);
        if (
            doc?.type !== DocType.Content ||
            destination?.type !== DocType.Post ||
            reference?.type !== DocType.Content
        )
            throw new NotFoundException(HIDDEN);
        const related = await this.query.getReadableDocs(
            [doc.parentId, doc.language, reference.language],
            caller.user,
            caller.readOptions,
        );
        const source = related.find((item) => item._id === doc.parentId),
            language = related.find((item) => item._id === doc.language),
            refLang = related.find((item) => item._id === reference.language);
        if (
            source?.type !== DocType.Post ||
            language?.type !== DocType.Language ||
            refLang?.type !== DocType.Language
        )
            throw new NotFoundException(HIDDEN);
        if (
            new Set([
                ...(source.tags ?? []),
                ...(destination.tags ?? []),
                ...source.memberOf,
                ...destination.memberOf,
                ...language.memberOf,
                ...refLang.memberOf,
            ]).size > 250
        )
            throw new BadRequestException(
                "These articles have too many groups or tags for one regrouping proposal. Review them in the CMS.",
            );
        if (
            docVersion(doc) !== args.version ||
            docVersion(destination) !== args.destinationVersion ||
            docVersion(reference) !== args.referenceVersion
        )
            throw new ConflictException(
                "An article changed since it was fetched. Fetch all versions again before proposing regrouping.",
            );
        const proposal: EditorialProposalDto = {
            _id: "pending",
            type: DocType.EditorialProposal,
            kind: "regroup_translation",
            providerId: caller.providerId,
            createdBy: caller.user.userId,
            createdTimeUtc: Date.now(),
            updatedTimeUtc: Date.now(),
            status: "pending",
            targetId: doc._id,
            parentId: source._id,
            language: language._id,
            memberOf: [...source.memberOf],
            languageGroups: [...language.memberOf],
            baseVersion: args.version,
            baseFingerprint: "",
            requestHash: "",
            reason: args.reason,
            changes: {},
            changedFields: [],
            changedCharacters: 0,
            impact:
                doc.status === PublishStatus.Published ||
                reference.status === PublishStatus.Published
                    ? "published"
                    : "draft",
            regroup: {
                destinationId: destination._id,
                referenceId: reference._id,
                referenceLanguage: refLang._id,
                referenceGroups: [...refLang.memberOf],
                sourceRevision: source._rev,
                sourceTitle: String(doc.title ?? "").slice(0, 500),
                referenceTitle: String(reference.title ?? "").slice(0, 500),
                source: settings(source),
                destination: settings(destination),
                sharedImageChanges:
                    hashJson(source.imageData ?? null) !== hashJson(destination.imageData ?? null),
                deleteEmptySource: args.deleteEmptySource,
            },
        };
        const context = await this.context(caller, proposal);
        this.verify(context);
        if (context.children.some((child) => child.status === PublishStatus.Published))
            proposal.impact = "published";
        for (const parent of [source, destination])
            if (!this.allowed(caller, parent.memberOf, DocType.Post, AclPermission.Edit, true))
                throw new ForbiddenException(
                    "Edit access to both articles is required to propose regrouping",
                );
        proposal.baseFingerprint = this.fingerprint(context);
        proposal.requestHash = createHash("sha256")
            .update(
                JSON.stringify({
                    providerId: caller.providerId,
                    author: caller.user.userId,
                    targetId: doc._id,
                    fingerprint: proposal.baseFingerprint,
                    plan: proposal.regroup,
                    reason: proposal.reason,
                }),
            )
            .digest("hex");
        proposal._id = uuidv5(proposal.requestHash, uuidv5.URL);
        const existing = (await this.db.getDoc(proposal._id)).docs?.[0] as EditorialProposalDto;
        if (
            existing?.type === DocType.EditorialProposal &&
            existing.requestHash === proposal.requestHash
        )
            return { ...(await this.describe(caller, existing)), duplicate: true };
        if (existing) throw new ConflictException("This proposal cannot be saved safely");
        try {
            const saved = await this.db.insertDoc(proposal, 0);
            proposal._rev = saved.rev;
        } catch (error) {
            const raced = (await this.db.getDoc(proposal._id)).docs?.[0] as EditorialProposalDto;
            if (
                raced?.type === DocType.EditorialProposal &&
                raced.requestHash === proposal.requestHash
            )
                return { ...(await this.describe(caller, raced)), duplicate: true };
            throw error;
        }
        return { ...this.summary(caller, proposal, context, true), duplicate: false };
    }

    private async save(proposal: EditorialProposalDto, patch: Partial<EditorialProposalDto>) {
        const next = { ...proposal, ...patch, updatedTimeUtc: Date.now() };
        const result = await this.db.insertDoc(next, 0);
        if (!result.ok)
            throw new ServiceUnavailableException(
                "The regrouping outcome could not be saved. Reload and finish approval.",
            );
        next._rev = result.rev;
        return next;
    }

    private async refreshLanguages(parentId: string) {
        const children = (await this.db.getArticleChildren(parentId)) as Child[];
        if (children.length > 100)
            throw new ConflictException("The article now exceeds the regrouping limit");
        const languages = [
            ...new Set(
                children
                    .filter((child) => child.status === PublishStatus.Published)
                    .map((child) => child.language),
            ),
        ].sort();
        const aliases = [...new Set(children.flatMap((child) => child.previousParentIds ?? []))]
            .filter((id) => id !== parentId)
            .sort();
        if (aliases.length > 128)
            throw new ConflictException("This article has too much regrouping history");
        for (const child of children) {
            const fresh = (await this.db.getDoc(child.id)).docs?.[0] as ContentDto;
            if (fresh?.type !== DocType.Content || fresh.parentId !== parentId)
                throw new ConflictException("An article changed while updating its language list");
            if (
                hashJson([...(fresh.availableTranslations ?? [])].sort()) !== hashJson(languages) ||
                hashJson(fresh.previousParentIds ?? []) !== hashJson(aliases)
            )
                await this.db.upsertDoc(
                    {
                        ...fresh,
                        availableTranslations: languages,
                        previousParentIds: aliases.length ? aliases : undefined,
                    },
                    fresh._rev,
                );
        }
    }

    private async cleanup(
        proposal: EditorialProposalDto,
        caller: EditorialCaller,
    ): Promise<{ cleanup: "deleted" | "retained"; cleanupReason: string }> {
        const plan = proposal.regroup;
        const retain = async (reason: string) => {
            await retireArticle(this.db, proposal.parentId, proposal._id);
            return { cleanup: "retained" as const, cleanupReason: reason };
        };
        if (!plan.deleteEmptySource) return retain("The old article was retained as requested.");
        const source = (await this.db.getDoc(proposal.parentId)).docs?.[0] as any;
        if (source) {
            if (!/^(?:[a-f0-9]{8}-[a-f0-9-]{27,}|post-[\w-]+)$/i.test(source._id))
                return retain(
                    "The old article uses a legacy identifier whose links need manual review, so it was retained.",
                );
            if ((await this.db.getArticleChildren(source._id)).length)
                return retain("The old article still has translations and was retained.");
            if (source._rev !== plan.sourceRevision)
                return retain("The old article changed and was retained.");
            if (source.media || source.imageData?.fileCollections?.length)
                return retain(
                    "The old article owns media or images and was retained. No storage files were deleted.",
                );
            for (const type of Object.values(SidecarType))
                if ((await this.db.getDoc(`sidecar-${source._id}-${type}`)).docs?.length)
                    return retain("The old article has attached private data and was retained.");
            if ((await this.db.getArticleReferences(source._id)).length)
                return retain("Other records still refer to the old article, so it was retained.");
            const freshCaller = {
                ...caller,
                user: {
                    ...caller.user,
                    accessMap: PermissionSystem.getAccessMap(caller.user.groups),
                },
            };
            if (
                !this.allowed(
                    freshCaller,
                    source.memberOf,
                    DocType.Post,
                    AclPermission.Delete,
                    true,
                )
            )
                return retain("Removal permission changed, so the old article was retained.");
            await retireArticle(this.db, source._id, proposal._id, plan.destinationId);
            await this.db.deleteDoc(source._id, source._rev);
        } else await retireArticle(this.db, proposal.parentId, proposal._id, plan.destinationId);
        // No cascading delete or storage cleanup: only this reviewed, empty parent is removed.
        const parent = {
            _id: proposal.parentId,
            type: DocType.Post,
            memberOf: plan.source.groups,
        } as any;
        await this.db.insertDeleteCmd({
            reason: DeleteReason.Deleted,
            doc: parent,
            prevDoc: parent,
        });
        for (const tagId of plan.source.tags) {
            const tag = (await this.db.getDoc(tagId)).docs?.[0] as any;
            if (tag?.type === DocType.Tag && tag.taggedDocs?.includes(parent._id))
                await this.db.upsertDoc(
                    { ...tag, taggedDocs: tag.taggedDocs.filter((id) => id !== parent._id) },
                    tag._rev,
                );
        }
        return {
            cleanup: "deleted",
            cleanupReason:
                "The empty old article was removed. Translation IDs, slugs and storage files were preserved.",
        };
    }

    async review(
        caller: EditorialCaller,
        proposal: EditorialProposalDto,
        version: string,
        decision: "apply" | "reject",
        comment: string,
        confirmRemoval = false,
    ) {
        if (caller.readOptions.mcp || !caller.user.userId || caller.user.anonymous)
            throw new ForbiddenException("Review regrouping in the CMS");
        let context = await this.context(caller, proposal);
        const view = this.summary(caller, proposal, context, true);
        if (
            (proposal.status === "applied" && decision === "apply") ||
            (proposal.status === "rejected" && decision === "reject")
        )
            return view;
        if (view.reviewVersion !== version)
            throw new ConflictException(
                "Another editor changed this proposal. Reload before reviewing.",
            );
        if (decision === "reject") {
            if (!view.canReject || !comment.trim())
                throw new BadRequestException(
                    "Only an untouched pending proposal can be rejected, with a reason",
                );
            proposal = await this.save(proposal, {
                status: "rejected",
                reviewedBy: caller.user.userId,
                reviewedTimeUtc: Date.now(),
                reviewComment: comment.trim(),
            });
            return this.summary(caller, proposal, context, true);
        }
        if (!view.canApply)
            throw new ConflictException(
                "The regrouping proposal is outdated or you lack edit, publish, assign or cleanup permissions",
            );
        if (proposal.regroup.deleteEmptySource && !confirmRemoval)
            throw new BadRequestException(
                "Explicitly confirm safe removal of the empty old article in the CMS",
            );
        if (proposal.status === "pending")
            proposal = await this.save(proposal, {
                status: "applying",
                reviewedBy: caller.user.userId,
                reviewedTimeUtc: Date.now(),
                reviewComment: comment.trim(),
            });
        try {
            const outcome = await withArticleMutationLocks(
                this.db,
                [
                    proposal.parentId,
                    proposal.regroup.destinationId,
                    ...proposal.regroup.source.tags,
                    ...proposal.regroup.destination.tags,
                ],
                proposal._id,
                async () => {
                    context = await this.context(caller, proposal);
                    if (!this.applyPermission(caller, proposal, context))
                        throw new ForbiddenException(
                            "Your article permissions changed during review",
                        );
                    if (!context.moved) this.verify(context);
                    if (!context.moved) {
                        if (this.fingerprint(context) !== proposal.baseFingerprint)
                            throw new ConflictException(
                                "An article or one of its translations changed. Prepare a new regrouping proposal.",
                            );
                        const priorReceipt = context.doc.editorialApproval;
                        if (priorReceipt) {
                            const previous = (await this.db.getDoc(priorReceipt.proposalId))
                                .docs?.[0] as EditorialProposalDto;
                            if (previous?.status === "applying")
                                throw new ConflictException(
                                    "Finish the earlier approval before regrouping this translation",
                                );
                        }
                        const validation = await validateChangeRequest(
                            {
                                doc: { ...context.doc, parentId: context.destination._id },
                                apiVersion: "0.0.0",
                            },
                            caller.user.groups,
                            this.db,
                            { allowParentChange: true },
                        );
                        if (!validation.validated) throw new BadRequestException(validation.error);
                        const prepared = validation.validatedData as ContentDto;
                        await processContentDto(prepared, this.db, undefined, context.doc, false);
                        if (
                            docVersion(prepared) !== docVersion(context.doc) ||
                            ["localisedImage", "audio", "video"].some(
                                (field) => prepared[field] !== context.doc[field],
                            )
                        )
                            throw new ConflictException(
                                "Regrouping would alter translation fields. Resolve those edits in the CMS first.",
                            );
                        const latest = await this.context(caller, proposal);
                        if (this.fingerprint(latest) !== proposal.baseFingerprint)
                            throw new ConflictException("The articles changed during regrouping");
                        if (!this.applyPermission(caller, proposal, latest))
                            throw new ForbiddenException(
                                "Your article permissions changed during regrouping",
                            );
                        const aliases = [
                            ...new Set([...(prepared.previousParentIds ?? []), proposal.parentId]),
                        ]
                            .filter((id) => id !== context.destination._id)
                            .sort();
                        if (aliases.length > 128)
                            throw new BadRequestException(
                                "This article has too much regrouping history; ask a maintainer to review it.",
                            );
                        prepared.previousParentIds = aliases;
                        prepared.updatedBy = proposal.reviewedBy;
                        prepared.editorialApproval = {
                            proposalId: proposal._id,
                            reviewedBy: proposal.reviewedBy,
                            reviewedTimeUtc: proposal.reviewedTimeUtc,
                        };
                        const moved = {
                            ...instanceToPlain(prepared),
                            _rev: context.doc._rev,
                            updatedTimeUtc: Math.max(
                                Date.now(),
                                (context.doc.updatedTimeUtc ?? 0) + 1,
                            ),
                        } as any;
                        await this.db.insertDoc(moved, 0);
                        context.doc = moved;
                        context.moved = true;
                    }
                    // Re-emitting an eviction on recovery is safe: it is older than the current moved copy.
                    const original = {
                        ...context.doc,
                        parentId: proposal.parentId,
                        memberOf: proposal.memberOf,
                    };
                    await this.db.insertDeleteCmd({
                        reason: DeleteReason.PermissionChange,
                        doc: context.doc,
                        prevDoc: original,
                        updatedTimeUtc: context.doc.updatedTimeUtc,
                    });
                    await this.refreshLanguages(proposal.parentId);
                    await this.refreshLanguages(proposal.regroup.destinationId);
                    return this.cleanup(proposal, caller);
                },
            );
            proposal = await this.save(proposal, {
                status: "applied",
                regroup: { ...proposal.regroup, ...outcome },
            });
            return await this.describe(caller, proposal);
        } catch (error) {
            if (error instanceof ArticleMutationUnavailable) throw error;
            const current = (await this.db.getDoc(proposal.targetId)).docs?.[0] as ContentDto;
            if (
                current?.editorialApproval?.proposalId !== proposal._id &&
                (error instanceof ConflictException ||
                    error instanceof BadRequestException ||
                    error instanceof ForbiddenException)
            ) {
                await this.save(proposal, {
                    status: "pending",
                    reviewedBy: undefined,
                    reviewedTimeUtc: undefined,
                    reviewComment: undefined,
                });
                throw error;
            }
            throw new ServiceUnavailableException(
                "Regrouping was interrupted. Reload and use Finish approval to complete language lists and safe cleanup. The saved translation must not be moved again.",
            );
        }
    }
}
