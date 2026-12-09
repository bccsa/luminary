import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    HttpException,
    Injectable,
    NotFoundException,
    ServiceUnavailableException,
} from "@nestjs/common";
import { createHash } from "crypto";
import { instanceToPlain } from "class-transformer";
import * as z from "zod";
import { DbService } from "../db/db.service";
import { ContentDto } from "../dto/ContentDto";
import { AclPermission, DeleteReason, DocType, PublishStatus } from "../enums";
import { QueryService } from "../endpoints/query.service";
import { readPermission, ReadOptions } from "../endpoints/readScope";
import { PermissionSystem } from "../permissions/permissions.service";
import { JwtUserDetails } from "../auth/authIdentity.service";
import { validateChangeRequest } from "../changeRequests/validateChangeRequest";
import processContentDto from "../changeRequests/documentProcessing/processContentDto";
import { withArticleMutationLocks } from "../changeRequests/articleMutationLock";
import { maskKeyHex } from "../util/maskKey";
import { docVersion, hashJson } from "./mcpDocs";

export const regroupInputSchema = z
    .object({
        mode: z
            .literal("apply")
            .describe("Required for direct linking; legacy proposal requests are rejected."),
        translationId: z.string().min(1).max(128),
        version: z.string().regex(/^[a-f0-9]{16}$/),
        destinationArticleId: z.string().min(1).max(128),
        destinationVersion: z.string().regex(/^[a-f0-9]{16}$/),
        referenceTranslationId: z.string().min(1).max(128),
        referenceVersion: z.string().regex(/^[a-f0-9]{16}$/),
        reason: z.string().trim().min(1).max(2000),
        deleteEmptySource: z
            .literal(false)
            .default(false)
            .describe("The source article is retained; deletion is not supported by this tool."),
    })
    .strict();
export type RegroupingInput = z.infer<typeof regroupInputSchema>;
export type RegroupingCaller = {
    user: JwtUserDetails;
    providerId: string;
    readOptions: ReadOptions;
};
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
/** Private execution receipt, written only when a direct move starts, never an approval proposal. */
export type RegroupingOperation = {
    _id: string;
    _rev?: string;
    type: DocType.Sidecar;
    sidecarType: "mcpArticleRegrouping";
    targetId: string;
    parentId: string;
    providerId: string;
    createdBy: string;
    createdTimeUtc: number;
    memberOf: string[];
    language: string;
    languageGroups: string[];
    baseVersion: string;
    baseFingerprint: string;
    requestHash: string;
    reason: string;
    live: boolean;
    status: "applying" | "applied";
    movedTimeUtc?: number;
    sourceTitle: string;
    referenceTitle: string;
    regroup: {
        destinationId: string;
        referenceId: string;
        referenceLanguage: string;
        referenceGroups: string[];
        sourceRevision: string;
        source: ReturnType<typeof settings>;
        destination: ReturnType<typeof settings>;
        deleteEmptySource: false;
    };
};
const HIDDEN = "No editable translation or article with that id, or you have no access to it";
const settings = (parent: any) => ({
    id: parent._id,
    groups: [...parent.memberOf],
    tags: [...(parent.tags ?? [])],
    layout: {
        postType: parent.postType,
        verticalTiles: parent.useVerticalTileLayout === true,
        showPublicationDate: parent.publishDateVisible === true,
        linkedDates: parent.linkDates === true,
        hasImage: !!parent.imageData?.fileCollections?.length,
        hasMedia: !!parent.media?.hlsUrl,
    },
});

@Injectable()
export class ArticleRegroupingService {
    constructor(
        private readonly db: DbService,
        private readonly query: QueryService,
    ) {}

    private fresh(caller: RegroupingCaller): RegroupingCaller {
        if (!caller.user.userId || caller.user.anonymous)
            throw new ForbiddenException(
                "A linked Luminary user is required to regroup translations",
            );
        return {
            ...caller,
            user: { ...caller.user, accessMap: PermissionSystem.getAccessMap(caller.user.groups) },
        };
    }
    private allowed(
        caller: RegroupingCaller,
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
        caller: RegroupingCaller,
        operation: RegroupingOperation,
        complete = true,
    ): Promise<Context> {
        const plan = operation.regroup;
        if (
            !caller.user.userId ||
            caller.user.anonymous ||
            operation.providerId !== caller.providerId ||
            !plan
        )
            throw new NotFoundException(HIDDEN);
        const read = readPermission(true, caller.readOptions);
        for (const groups of [operation.memberOf, plan.destination.groups])
            if (
                !this.allowed(caller, groups, DocType.Post, read) ||
                !this.allowed(caller, groups, DocType.Post, AclPermission.Translate)
            )
                throw new NotFoundException(HIDDEN);
        for (const groups of [operation.languageGroups, plan.referenceGroups])
            if (
                !this.allowed(caller, groups, DocType.Language, read) ||
                !this.allowed(caller, groups, DocType.Language, AclPermission.Translate)
            )
                throw new NotFoundException(HIDDEN);
        const docs = await this.query.getReadableDocs(
            [
                operation.targetId,
                operation.parentId,
                plan.destinationId,
                plan.referenceId,
                operation.language,
                plan.referenceLanguage,
            ],
            caller.user,
            caller.readOptions,
        );
        const byId = new Map(docs.map((doc) => [doc._id, doc]));
        const doc = byId.get(operation.targetId),
            source = byId.get(operation.parentId),
            destination = byId.get(plan.destinationId),
            reference = byId.get(plan.referenceId);
        const language = byId.get(operation.language),
            referenceLanguage = byId.get(plan.referenceLanguage);
        const moved =
            doc?.parentId === plan.destinationId && doc?.articleRegroupingId === operation._id;
        if (
            doc?.type !== DocType.Content ||
            doc.deleteReq ||
            doc.language !== operation.language ||
            ![operation.parentId, plan.destinationId].includes(doc.parentId) ||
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
        const inspectChildren = complete && operation.status === "applying";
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
                    operation.language,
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
                              `sidecar-${operation.parentId}-hlsEncryptionKey`,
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
                "The translation has moved since this regrouping was prepared",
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
        caller: RegroupingCaller,
        operation: RegroupingOperation,
        context: Context,
    ) {
        caller = {
            ...caller,
            user: { ...caller.user, accessMap: PermissionSystem.getAccessMap(caller.user.groups) },
        };
        const sourceGroups = context.source?.memberOf ?? operation.memberOf,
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
        return true;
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

    /** Read and validate a move without persisting any request awaiting approval. */
    async prepare(caller: RegroupingCaller, input: RegroupingInput) {
        caller = this.fresh(caller);
        const args = regroupInputSchema.parse(input);
        const requestHash = createHash("sha256")
            .update(
                JSON.stringify({ providerId: caller.providerId, userId: caller.user.userId, args }),
            )
            .digest("hex");
        const id = `sidecar-${args.translationId}-mcpRegrouping-${requestHash}`;
        const existing = (await this.db.getDoc(id)).docs?.[0] as RegroupingOperation;
        if (existing) {
            if (
                existing.type !== DocType.Sidecar ||
                existing.sidecarType !== "mcpArticleRegrouping" ||
                existing.requestHash !== requestHash ||
                existing.createdBy !== caller.user.userId ||
                existing.providerId !== caller.providerId
            )
                throw new ConflictException("The regrouping receipt could not be verified");
            const context = await this.context(caller, existing, existing.status !== "applied");
            if (!this.applyPermission(caller, existing, context))
                throw new ForbiddenException(
                    "You no longer have permission to finish this regrouping",
                );
            return { operation: existing, resumed: true };
        }
        const docs = await this.query.getReadableDocs(
            [args.translationId, args.destinationArticleId, args.referenceTranslationId],
            caller.user,
            caller.readOptions,
        );
        const doc = docs.find((d) => d._id === args.translationId),
            destination = docs.find((d) => d._id === args.destinationArticleId),
            reference = docs.find((d) => d._id === args.referenceTranslationId);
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
        const source = related.find((d) => d._id === doc.parentId),
            language = related.find((d) => d._id === doc.language),
            refLang = related.find((d) => d._id === reference.language);
        if (
            source?.type !== DocType.Post ||
            language?.type !== DocType.Language ||
            refLang?.type !== DocType.Language
        )
            throw new NotFoundException(HIDDEN);
        if (
            docVersion(doc) !== args.version ||
            docVersion(destination) !== args.destinationVersion ||
            docVersion(reference) !== args.referenceVersion
        )
            throw new ConflictException(
                "An article changed since it was fetched. Fetch all three documents again before regrouping.",
            );
        if (
            new Set([
                ...source.memberOf,
                ...destination.memberOf,
                ...(source.tags ?? []),
                ...(destination.tags ?? []),
                ...language.memberOf,
                ...refLang.memberOf,
            ]).size > 250
        )
            throw new BadRequestException("These articles exceed the regrouping scope limit");
        const operation: RegroupingOperation = {
            _id: id,
            type: DocType.Sidecar,
            sidecarType: "mcpArticleRegrouping",
            targetId: doc._id,
            parentId: source._id,
            providerId: caller.providerId,
            createdBy: caller.user.userId,
            createdTimeUtc: Date.now(),
            memberOf: [...source.memberOf],
            language: language._id,
            languageGroups: [...language.memberOf],
            baseVersion: args.version,
            baseFingerprint: "",
            requestHash,
            sourceTitle: String(doc.title ?? "").slice(0, 500),
            referenceTitle: String(reference.title ?? "").slice(0, 500),
            reason: args.reason,
            status: "applying",
            live: false,
            regroup: {
                destinationId: destination._id,
                referenceId: reference._id,
                referenceLanguage: refLang._id,
                referenceGroups: [...refLang.memberOf],
                sourceRevision: source._rev,
                source: settings(source),
                destination: settings(destination),
                deleteEmptySource: false,
            },
        };
        const context = await this.context(caller, operation);
        this.verify(context);
        if (!this.applyPermission(caller, operation, context))
            throw new ForbiddenException(
                "Edit, Translate and MCP access to both articles and their languages are required; published articles also require Publish, and changed groups require Assign",
            );
        operation.live = context.children.some((c) => c.status === PublishStatus.Published);
        operation.baseFingerprint = this.fingerprint(context);
        return { operation, resumed: false };
    }

    describe(operation: RegroupingOperation) {
        return (
            `Link translation ${JSON.stringify(operation.sourceTitle)} (${JSON.stringify(operation.targetId)}) to the English article ${JSON.stringify(operation.referenceTitle)}. Move it from article ${JSON.stringify(operation.parentId)} to ${JSON.stringify(operation.regroup.destinationId)}.\n` +
            `Source settings: ${JSON.stringify(operation.regroup.source)}\nDestination settings: ${JSON.stringify(operation.regroup.destination)}\n` +
            "Keep its ID, language, text, slug, media fields and publication dates. Inherit the destination article's groups, tags, images and layout. Retain the source article. No approval proposal will be created."
        );
    }

    /** Resume from a private receipt after an uncertain response; never apply a move twice. */
    async apply(caller: RegroupingCaller, expected: RegroupingOperation) {
        caller = this.fresh(caller);
        try {
            return await withArticleMutationLocks(
                this.db,
                [expected.parentId, expected.regroup.destinationId],
                expected._id,
                async () => {
                    let stored = (await this.db.getDoc(expected._id))
                        .docs?.[0] as RegroupingOperation;
                    if (
                        stored &&
                        (stored.type !== DocType.Sidecar ||
                            stored.requestHash !== expected.requestHash ||
                            stored.createdBy !== caller.user.userId ||
                            stored.providerId !== caller.providerId)
                    )
                        throw new ConflictException("The regrouping receipt changed");
                    const operation = stored ?? expected;
                    let context = await this.context(
                        caller,
                        operation,
                        operation.status !== "applied",
                    );
                    if (!this.applyPermission(caller, operation, context))
                        throw new ForbiddenException(
                            "Your article permissions changed during regrouping",
                        );
                    if (operation.status === "applied") {
                        if (!context.moved)
                            throw new ConflictException(
                                "The translation has been regrouped again since this request",
                            );
                        return this.result(operation, context.doc, true);
                    }
                    if (!context.moved) {
                        this.verify(context);
                        if (this.fingerprint(context) !== operation.baseFingerprint)
                            throw new ConflictException(
                                "An article or translation changed. Fetch all three documents again before regrouping.",
                            );
                        const previousId = context.doc.articleRegroupingId;
                        if (previousId) {
                            const previous = (await this.db.getDoc(previousId))
                                .docs?.[0] as RegroupingOperation;
                            if (previous?.status === "applying" && previous._id !== operation._id)
                                throw new ConflictException(
                                    "Finish the earlier regrouping before moving this translation again",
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
                                "Regrouping would change translation fields. Resolve those changes in the CMS first.",
                            );
                        const latest = await this.context(caller, operation);
                        if (this.fingerprint(latest) !== operation.baseFingerprint)
                            throw new ConflictException("The articles changed during regrouping");
                        if (!this.applyPermission(caller, operation, latest))
                            throw new ForbiddenException(
                                "Your article permissions changed during regrouping",
                            );
                        if (!stored) {
                            const saved = await this.db.insertDoc(operation, 0);
                            if (!saved.ok)
                                throw new ServiceUnavailableException(
                                    "Regrouping could not start; retry the same request",
                                );
                            operation._rev = saved.rev;
                        }
                        const aliases = [
                            ...new Set([...(prepared.previousParentIds ?? []), operation.parentId]),
                        ]
                            .filter((id) => id !== context.destination._id)
                            .sort();
                        if (aliases.length > 128)
                            throw new BadRequestException(
                                "This article has too much regrouping history",
                            );
                        prepared.previousParentIds = aliases;
                        prepared.articleRegroupingId = operation._id;
                        prepared.updatedBy = caller.user.userId;
                        const moved = {
                            ...instanceToPlain(prepared),
                            _rev: context.doc._rev,
                            updatedTimeUtc: Math.max(
                                Date.now(),
                                (context.doc.updatedTimeUtc ?? 0) + 1,
                            ),
                        };
                        const saved = await this.db.insertDoc(moved, 0);
                        if (!saved.ok)
                            throw new ServiceUnavailableException(
                                "The move outcome could not be confirmed; retry the same request",
                            );
                        context.doc = { ...moved, _rev: saved.rev };
                    }
                    const original = {
                        ...context.doc,
                        parentId: operation.parentId,
                        memberOf: operation.memberOf,
                    };
                    await this.db.insertDeleteCmd({
                        reason: DeleteReason.PermissionChange,
                        doc: context.doc,
                        prevDoc: original,
                        updatedTimeUtc: context.doc.updatedTimeUtc,
                    });
                    await this.refreshLanguages(operation.parentId);
                    await this.refreshLanguages(operation.regroup.destinationId);
                    const final = (await this.db.getDoc(operation.targetId))
                        .docs?.[0] as ContentDto;
                    const saved = await this.db.insertDoc(
                        { ...operation, status: "applied", movedTimeUtc: Date.now() },
                        0,
                    );
                    if (!saved.ok)
                        throw new ServiceUnavailableException(
                            "The translation moved but its completion could not be recorded. Retry the same request.",
                        );
                    return this.result(operation, final, !!stored);
                },
            );
        } catch (error) {
            if (error instanceof HttpException) throw error;
            throw new ServiceUnavailableException(
                "Regrouping could not be completed. Retry the exact same request to check and finish it.",
            );
        }
    }
    private result(operation: RegroupingOperation, doc: any, duplicate: boolean) {
        return {
            status: "applied",
            applied: true,
            translationId: operation.targetId,
            sourceArticleId: operation.parentId,
            destinationArticleId: operation.regroup.destinationId,
            version: docVersion(doc),
            duplicate,
            sourceRetained: true,
            message:
                "The orphaned translation was linked directly. Its ID and content were preserved; the source article was retained. No approval proposal was created.",
        };
    }
}
