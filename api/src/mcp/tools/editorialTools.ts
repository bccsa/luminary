import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { DocType } from "../../enums";
import { runQuery } from "../../endpoints/requestPipeline";
import {
    ArticleFinding,
    articleProfile,
    compareArticleProfiles,
    matchEvidence,
    publicArticleProfile,
} from "../articleAudit";
import { cmsLink, decodeCursor, docVersion, encodeCursor, hashJson } from "../mcpDocs";
import { defineTool, ToolEnv, ToolError, toolResult } from "../mcpContext";
import { nestingDepth } from "../textPaging";
import { languagesFor, resolveLanguage } from "./readTools";

const MCP = { mcp: true };
const MAX_CANDIDATES = 10;
const MAX_TRANSLATIONS = 100;
const MAX_HTML_CHARS = 4_000_000;
const MAX_NESTING = 32;
const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const matchCursor = z
    .object({
        sourceId: z.string(),
        sourceVersion: z.string(),
        parentId: z.string(),
        parentVersion: z.string(),
        referenceLanguageId: z.string(),
        ts: z.number().finite(),
        id: z.string(),
    })
    .strict();

function referenceLanguage(env: ToolEnv, value?: string) {
    if (value) return resolveLanguage(env, value);
    const english = languagesFor(env).find((language) => /^(en|eng)$/i.test(language.languageCode));
    if (!english)
        throw new ToolError(
            "No readable English language is configured; give referenceLanguage using a language code or id from whoami.",
        );
    return english;
}

async function loadArticle(env: ToolEnv, id: string) {
    const [doc] = await env.deps.queryService.getReadableDocs([id], env.session.user, MCP);
    const parent =
        doc?.type === DocType.Content
            ? (
                  await env.deps.queryService.getReadableDocs([doc.parentId], env.session.user, MCP)
              )[0]
            : doc;
    if (parent?.type !== DocType.Post)
        throw new ToolError("No article with that id, or you have no access to it");
    return { parent, doc };
}

function checkBudget(docs: any[]) {
    if (
        docs.length > MAX_TRANSLATIONS ||
        docs.reduce((size, doc) => size + (doc.text?.length ?? 0), 0) > MAX_HTML_CHARS
    )
        throw new ToolError(
            "This analysis exceeds the translation or text-size limit. For matching, use a smaller limit or fewer candidateIds; otherwise inspect the article with fetch and fetch_text.",
        );
    // Profiling cost grows with nesting depth, which the character budget doesn't bound.
    if (docs.some((doc) => nestingDepth(doc.text ?? "") > MAX_NESTING))
        throw new ToolError(
            "A translation's HTML is nested too deeply to analyze. Inspect it with fetch and fetch_text instead.",
        );
}

function layout(parent: any) {
    return {
        postType: parent.postType,
        useVerticalTileLayout: parent.useVerticalTileLayout === true,
        publishDateVisible: parent.publishDateVisible === true,
        linkDates: parent.linkDates === true,
        hasImage: !!parent.imageData?.fileCollections?.length,
        hasMedia: !!parent.media?.hlsUrl,
    };
}

function profileResult(env: ToolEnv, doc: any, parent: any, profile = articleProfile(doc)) {
    return {
        ...publicArticleProfile(profile),
        language:
            languagesFor(env).find((language) => language._id === doc.language)?.languageCode ??
            doc.language,
        url: cmsLink(
            { ...doc, parentType: DocType.Post, parentPostType: parent.postType },
            env.session.settings.cmsUrl,
            languagesFor(env),
        ),
    };
}

/** Read-only editorial observations; no proposals, regrouping, approvals, or deletes are performed. */
export function registerEditorialTools(server: McpServer, env: ToolEnv): void {
    defineTool(
        server,
        env,
        "audit_article",
        {
            title: "Check an article and its translations",
            description:
                "Read-only article audit. Give a post id or one of its translation ids. Compares all readable translations with English by default: headings, paragraph/list structure, formatting, text length and localised media. Reports missing/duplicate translations and bounded title/body excerpts. Differences need review; this does not judge translated title meaning or prove semantic equivalence. Use fetch/fetch_text to read full text before judging meaning. Never edits or groups documents.",
            inputSchema: z
                .object({
                    id: z.string().min(1).max(128),
                    referenceLanguage: z.string().min(1).max(128).optional(),
                    expectedLanguages: z
                        .array(z.string().min(1).max(128))
                        .min(1)
                        .max(30)
                        .optional()
                        .describe(
                            "Languages expected on this article; defaults to the readable configured languages. Missing translations are observations, not proof of an error.",
                        ),
                })
                .strict(),
            annotations: readOnly,
        },
        async (args) => {
            const { parent } = await loadArticle(env, args.id);
            const reference = referenceLanguage(env, args.referenceLanguage);
            const expected = args.expectedLanguages
                ? args.expectedLanguages.map((value) => resolveLanguage(env, value))
                : languagesFor(env);
            const docs = await env.deps.queryService.getReadableContentByParent(
                [parent._id],
                env.session.user,
                MCP,
            );
            checkBudget(docs);
            const profiles = docs.map(articleProfile);
            const references = profiles.filter((profile) => profile.languageId === reference._id);
            const baseline = references.length === 1 ? references[0] : undefined;
            const findings: ArticleFinding[] = [];
            if (!references.length)
                findings.push({
                    code: "missing_reference_translation",
                    message:
                        "No readable reference-language translation is attached to this article. It may be stored separately; use find_article_matches to look for candidates.",
                });
            if (references.length > 1)
                findings.push({
                    code: "ambiguous_reference_translation",
                    message:
                        "Multiple reference-language translations are attached; resolve the duplicate before choosing a baseline.",
                });
            for (const language of new Map(
                expected.map((language) => [language._id, language]),
            ).values()) {
                if (!profiles.some((profile) => profile.languageId === language._id))
                    findings.push({
                        code: "missing_expected_translation",
                        message: `No readable ${language.name} translation is attached. Confirm whether this language is expected.`,
                    });
            }
            const counts = new Map<string, number>();
            for (const profile of profiles) {
                counts.set(profile.languageId, (counts.get(profile.languageId) ?? 0) + 1);
                if (!profile.title.trim())
                    findings.push({
                        code: "empty_title",
                        message: "The translation title is empty.",
                        translationId: profile.id,
                    });
                if (!profile.textLength)
                    findings.push({
                        code: "empty_text",
                        message:
                            "The translation has no readable body text; confirm whether a media-only article is intentional.",
                        translationId: profile.id,
                    });
                if (
                    profile.headingLevels.some(
                        (level, index, levels) => index > 0 && level > levels[index - 1] + 1,
                    )
                )
                    findings.push({
                        code: "skipped_heading_level",
                        message: "The heading hierarchy skips a level.",
                        translationId: profile.id,
                    });
                if (baseline && profile.id !== baseline.id)
                    findings.push(...compareArticleProfiles(baseline, profile));
            }
            for (const [languageId, count] of counts) {
                if (count > 1)
                    findings.push({
                        code: "duplicate_language",
                        message: `${count} readable translations use language ${languageId}; review before regrouping.`,
                    });
            }
            return toolResult({
                articleId: parent._id,
                articleVersion: docVersion(parent),
                layout: layout(parent),
                referenceLanguage: {
                    id: reference._id,
                    code: reference.languageCode,
                    name: reference.name,
                },
                referenceTranslationId: baseline?.id ?? null,
                translations: docs.map((doc, index) =>
                    profileResult(env, doc, parent, profiles[index]),
                ),
                findings,
                requiresSemanticReview: true,
                notes: [
                    "Only content readable through your MCP permissions was checked. Missing here does not prove that inaccessible content does not exist.",
                    "Translated titles and wording can differ correctly. Fetch all text pages to review meaning; structure and length alone cannot confirm a match.",
                ],
            });
        },
    );

    defineTool(
        server,
        env,
        "find_article_matches",
        {
            title: "Find possible article matches for a translation",
            description:
                "Read-only candidate discovery for a translation stored under a separate article. English is the default reference language. Pages through reference translations of the same post type with a stable cursor, or compares up to ten explicit candidateIds (post or reference-language translation ids). Rank is only within this page and uses shared tags/images/links and structure, not bilingual meaning. For cross-language matching, first search using suitable English keywords, then supply candidateIds. Inspect all text pages and ask an editor to verify matches. Never moves, deletes, or edits content.",
            inputSchema: z
                .object({
                    translationId: z.string().min(1).max(128),
                    referenceLanguage: z.string().min(1).max(128).optional(),
                    candidateIds: z
                        .array(z.string().min(1).max(128))
                        .min(1)
                        .max(MAX_CANDIDATES)
                        .describe(
                            "Post ids or specific reference-language translation ids to inspect; use search to narrow candidates by topic.",
                        )
                        .optional(),
                    limit: z.number().int().min(1).max(MAX_CANDIDATES).optional(),
                    cursor: z.string().min(1).max(8192).optional(),
                })
                .strict(),
            annotations: readOnly,
        },
        async (args) => {
            if (args.candidateIds && args.cursor)
                throw new ToolError("Use candidateIds or cursor, not both");
            const { doc: source, parent } = await loadArticle(env, args.translationId);
            if (source.type !== DocType.Content)
                throw new ToolError("translationId must identify a translation, not a post");
            const reference = referenceLanguage(env, args.referenceLanguage);
            const binding = {
                sourceId: source._id,
                sourceVersion: hashJson({
                    version: docVersion(source),
                    language: source.language,
                    image: source.localisedImage,
                    audio: source.audio,
                    video: source.video,
                }),
                parentId: parent._id,
                parentVersion: hashJson({
                    version: docVersion(parent),
                    images: parent.imageData?.fileCollections?.map((image: any) => image.id),
                }),
                referenceLanguageId: reference._id,
            };
            const after = args.cursor ? decodeCursor(args.cursor, matchCursor) : undefined;
            if (after && Object.entries(binding).some(([key, value]) => after[key] !== value))
                throw new ToolError(
                    "The source article changed, or this cursor belongs to a different source or reference language. Start the match search again.",
                );

            const limit = args.limit ?? MAX_CANDIDATES;
            let referenceDocs: any[];
            let parents: any[];
            let nextCursor: string | undefined;
            let suppliedTranslations: any[] | undefined;
            let explicitCandidatesTruncated = false;
            if (args.candidateIds) {
                const supplied = await env.deps.queryService.getReadableDocs(
                    args.candidateIds,
                    env.session.user,
                    MCP,
                );
                const ids = [
                    ...new Set(
                        supplied
                            .map((doc) =>
                                doc.type === DocType.Post
                                    ? doc._id
                                    : doc.type === DocType.Content
                                      ? doc.parentId
                                      : undefined,
                            )
                            .filter(Boolean),
                    ),
                ];
                parents = (
                    await env.deps.queryService.getReadableDocs(ids, env.session.user, MCP)
                ).filter(
                    (candidate) =>
                        candidate.type === DocType.Post &&
                        candidate.postType === parent.postType &&
                        candidate._id !== parent._id,
                );
                const translations = await env.deps.queryService.getReadableContentByParent(
                    parents.map((candidate) => candidate._id),
                    env.session.user,
                    MCP,
                );
                checkBudget([source, ...translations]);
                suppliedTranslations = translations;
                const explicitPosts = new Set(
                    supplied.filter((doc) => doc.type === DocType.Post).map((doc) => doc._id),
                );
                const explicitTranslations = new Set(
                    supplied.filter((doc) => doc.type === DocType.Content).map((doc) => doc._id),
                );
                referenceDocs = translations.filter(
                    (doc) =>
                        doc.language === reference._id &&
                        (explicitPosts.has(doc.parentId) || explicitTranslations.has(doc._id)),
                );
                explicitCandidatesTruncated = referenceDocs.length > limit;
                referenceDocs = referenceDocs.slice(0, limit);
            } else {
                const result = await runQuery(
                    {
                        queryService: env.deps.queryService,
                        configService: env.deps.configService,
                        rateLimiter: env.deps.queryRateLimiter,
                        logger: env.deps.logger,
                    },
                    {
                        selector: {
                            type: DocType.Content,
                            parentType: DocType.Post,
                            parentPostType: parent.postType,
                            language: reference._id,
                            ...(after
                                ? {
                                      // CouchDB only narrows the index scan on top-level
                                      // conditions; the $or alone would rescan every page.
                                      updatedTimeUtc: { $lte: after.ts },
                                      $or: [
                                          { updatedTimeUtc: { $lt: after.ts } },
                                          { updatedTimeUtc: after.ts, _id: { $lt: after.id } },
                                      ],
                                  }
                                : { updatedTimeUtc: { $gte: 0 } }),
                        },
                        sort: [
                            { language: "desc" },
                            { parentPostType: "desc" },
                            { updatedTimeUtc: "desc" },
                            { _id: "desc" },
                        ],
                        use_index: "mcp-article-match-index",
                        limit: limit + 1,
                        identifier: "mcp",
                        cms: true,
                    },
                    env.session.user,
                    env.session.identityKey,
                    MCP,
                );
                const rows = result.docs ?? [];
                referenceDocs = rows.slice(0, limit);
                if (rows.length > limit) {
                    const last = referenceDocs[referenceDocs.length - 1];
                    nextCursor = encodeCursor({
                        ...binding,
                        ts: last.updatedTimeUtc,
                        id: last._id,
                    });
                }
                parents = (
                    await env.deps.queryService.getReadableDocs(
                        [...new Set(referenceDocs.map((doc) => doc.parentId))],
                        env.session.user,
                        MCP,
                    )
                ).filter(
                    (candidate) =>
                        candidate.type === DocType.Post &&
                        candidate.postType === parent.postType &&
                        candidate._id !== parent._id,
                );
            }
            const parentMap = new Map(parents.map((candidate) => [candidate._id, candidate]));
            referenceDocs = referenceDocs.filter((doc) => parentMap.has(doc.parentId));
            const siblings = await env.deps.queryService.getReadableContentByParent(
                suppliedTranslations ? [parent._id] : [parent._id, ...parentMap.keys()],
                env.session.user,
                MCP,
            );
            if (suppliedTranslations) siblings.push(...suppliedTranslations);
            checkBudget([
                ...new Map(
                    [source, ...referenceDocs, ...siblings].map((doc) => [doc._id, doc]),
                ).values(),
            ]);
            const sourceProfile = articleProfile(source);
            const candidates = referenceDocs
                .map((doc) => {
                    const candidateParent = parentMap.get(doc.parentId);
                    const candidateProfile = articleProfile(doc);
                    return {
                        articleId: candidateParent._id,
                        articleVersion: docVersion(candidateParent),
                        translation: profileResult(env, doc, candidateParent, candidateProfile),
                        layout: layout(candidateParent),
                        ...matchEvidence(sourceProfile, candidateProfile, parent, candidateParent),
                        findings: compareArticleProfiles(candidateProfile, sourceProfile),
                        sourceLanguageAlreadyPresent: siblings.some(
                            (sibling) =>
                                sibling.parentId === candidateParent._id &&
                                sibling.language === source.language,
                        ),
                        referenceLanguageDuplicated:
                            siblings.filter(
                                (sibling) =>
                                    sibling.parentId === candidateParent._id &&
                                    sibling.language === reference._id,
                            ).length > 1,
                        requiresSemanticReview: true,
                    };
                })
                .sort(
                    (a, b) => b.score - a.score || a.translation.id.localeCompare(b.translation.id),
                );
            return toolResult({
                source: {
                    articleId: parent._id,
                    translation: profileResult(env, source, parent, sourceProfile),
                    layout: layout(parent),
                    hasReferenceTranslation: siblings.some(
                        (doc) => doc.parentId === parent._id && doc.language === reference._id,
                    ),
                },
                referenceLanguage: {
                    id: reference._id,
                    code: reference.languageCode,
                    name: reference.name,
                },
                candidates,
                coverage: {
                    mode: args.candidateIds ? "explicit_candidates" : "indexed_page",
                    rankingScope: "current_page",
                    exhaustive: false,
                    explicitCandidatesTruncated,
                },
                ...(nextCursor ? { nextCursor } : {}),
                notes: [
                    "Candidates are suggestions, not confirmed translations. Shared structure, tags, or links alone do not establish matching meaning.",
                    "Discovery examines a bounded page. Continue with nextCursor even when this page has no candidates; use search and explicit candidateIds to narrow by topic.",
                    "Existing translations in the source language and duplicate reference translations need editor review. No records were changed.",
                ],
            });
        },
    );
}
