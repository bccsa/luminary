import { Injectable, Inject, HttpException, HttpStatus } from "@nestjs/common";
import { DbService } from "../db/db.service";
import { AclPermission, DocType, PublishStatus, Uuid } from "../enums";
import { PermissionSystem } from "../permissions/permissions.service";
import { WINSTON_MODULE_PROVIDER } from "nest-winston";
import { Logger } from "winston";
import { JwtUserDetails } from "../auth/authIdentity.service";
import { LanguageDto } from "../dto/LanguageDto";
import { ContentDto } from "../dto/ContentDto";
import { FtsSearchReqDto } from "../dto/FtsSearchReqDto";
import { FtsSearchResultDto } from "../dto/FtsSearchResultDto";
import {
    FTS_BM25_B,
    FTS_BM25_K1,
    FTS_DEFAULT_LIMIT,
    FTS_MAX_TRIGRAM_DOC_PERCENT,
    bm25Score,
    generateSearchTrigrams,
    idf,
    queryWords,
    wordMatchScoreOf,
} from "../util/ftsScoring";
import { normalizeText } from "../util/ftsIndexing";
import { FtsScoringCache, FtsScoringEntry } from "./ftsScoringCache";
import { FtsContentCache, FtsContentDetails, detailsFromDoc } from "./ftsContentCache";

/** Document fields a strict (sorted) Content FTS search may order by. */
const FTS_SORT_FIELDS = new Set(["title", "publishDate", "expiryDate", "updatedTimeUtc"]);

/**
 * Per-doctype config for the strict-only *aux* FTS path (non-Content doctypes such as User
 * and Redirect). Each has its own trigram view emitting a named metadata object; the path
 * does substring-AND on {@link AuxFtsConfig.matchFields} + field sort + permission/group
 * filtering, with no BM25/relevance.
 */
type AuxFtsConfig = {
    docType: DocType;
    /** CouchDB trigram view (== design-doc id) for this doctype. */
    viewName: string;
    /** Metadata fields the query is substring-AND matched against. */
    matchFields: string[];
    /** Allowlisted sort fields for this doctype. */
    sortFields: Set<string>;
    /** Used when the request omits a valid sort. */
    defaultSort: { field: string; direction: "asc" | "desc" };
};

const AUX_FTS_CONFIG: Partial<Record<DocType, AuxFtsConfig>> = {
    [DocType.User]: {
        docType: DocType.User,
        viewName: "fts-trigram-index-user",
        matchFields: ["name", "email"],
        sortFields: new Set(["name", "email", "updatedTimeUtc", "lastLogin"]),
        defaultSort: { field: "name", direction: "asc" },
    },
    [DocType.Redirect]: {
        docType: DocType.Redirect,
        viewName: "fts-trigram-index-redirect",
        matchFields: ["slug", "toSlug"],
        sortFields: new Set(["slug", "updatedTimeUtc"]),
        defaultSort: { field: "updatedTimeUtc", direction: "desc" },
    },
};

/** Doc-level metadata captured for the strict path (substring match + field sort). */
type StrictMeta = {
    title: string | null;
    author: string | null;
    publishDate: number | null;
    expiryDate: number | null;
    updatedTimeUtc: number | null;
};

/**
 * Size of the blocks candidates are exact-scored in. Candidates are pre-ranked by
 * `Σ idf·tf` (length-norm-free, strongly correlated with final BM25), split into
 * fixed blocks of this size, and each block is re-ranked by the full BM25 + word-match
 * score. A page fetches only the blocks it overlaps, so a result's position never
 * depends on which page was asked for — growing the exact-scored set with the offset
 * re-ranked earlier pages and repeated their results on later ones. Kept modest
 * because each fetched doc carries its large `fts` array (stripped before returning).
 */
const FTS_TOP_K = 150;

/**
 * High-df trigram pruning. After dropping over-common trigrams (`maxTrigramDocPercent`),
 * keep only the most discriminative (lowest-df) remaining trigrams within a candidate-row
 * budget — the number of candidate rows a trigram contributes is ≈ its document frequency.
 * Common trigrams add many rows but little ranking signal (low IDF), so dropping them
 * shrinks the candidate scan and the JS filter loop with minimal ranking impact.
 *
 * `FTS_CANDIDATE_ROW_BUDGET` caps the summed df of kept trigrams (≈ candidate rows fetched).
 * `FTS_MIN_TRIGRAMS` is a floor: always keep at least this many of the rarest trigrams even
 * if that exceeds the budget, so short/uncommon queries still match.
 */
const FTS_CANDIDATE_ROW_BUDGET = 3000;
const FTS_MIN_TRIGRAMS = 3;

export type FtsSearchStats = {
    trigrams: number;
    keptTrigrams: number;
    estimatedCandidateRows: number;
    candidateRows: number;
    survivors: number;
    topK: number;
    candidateRowBudget: number;
};

export type FtsSearchWithStats = {
    results: FtsSearchResultDto[];
    stats: FtsSearchStats;
};

/**
 * Server-side full-text search.
 *
 * Reproduces the offline (client-side) trigram + BM25 ranking from
 * `shared/src/fts/ftsSearch.ts` against the full corpus, enforcing the user's view
 * permissions and (on the non-CMS path) published/scheduled/expired/language
 * visibility. See ADR 0010.
 */
@Injectable()
export class FtsSearchService {
    /** In-memory languages cache for the accessible-language filter (mirrors QueryService). */
    private languages: LanguageDto[] = [];
    private readonly scoringCache: FtsScoringCache;
    private readonly contentCache: FtsContentCache;

    constructor(
        @Inject(WINSTON_MODULE_PROVIDER)
        private readonly logger: Logger,
        private db: DbService,
    ) {
        this.scoringCache = new FtsScoringCache(db);
        this.contentCache = new FtsContentCache(db);
        this.db.on("languageUpdate", (doc) => {
            if (doc.type === DocType.Language) {
                const i = this.languages.findIndex((l) => l._id == doc._id);
                if (i >= 0) this.languages[i] = doc;
                else this.languages.push(doc);
            } else if (doc.type === DocType.DeleteCmd) {
                const i = this.languages.findIndex((l) => l._id == doc._id);
                if (i >= 0) this.languages.splice(i, 1);
            }
        });

        // Drop the cache on disconnect so changes missed during the outage don't linger.
        this.db.on("disconnect", () => {
            this.languages = [];
        });
        this.db.on("reconnect", () => {
            this.loadLanguages();
        });

        this.loadLanguages();
    }

    private loadLanguages() {
        this.db
            .executeFindQuery({
                selector: { type: DocType.Language },
                limit: Number.MAX_SAFE_INTEGER,
                use_index: "sync-language-index",
            })
            .then((res) => {
                // Merge by _id so concurrent change-stream updates aren't clobbered (see QueryService).
                for (const doc of res.docs as LanguageDto[]) {
                    const i = this.languages.findIndex((l) => l._id == doc._id);
                    if (i >= 0) this.languages[i] = doc;
                    else this.languages.push(doc);
                }
            })
            .catch((err) => {
                this.logger.error("Failed to load languages cache", err);
            });
    }

    async search(req: FtsSearchReqDto, userDetails: JwtUserDetails): Promise<FtsSearchResultDto[]> {
        return (await this.searchWithStats(req, userDetails)).results;
    }

    async searchWithStats(
        req: FtsSearchReqDto,
        userDetails: JwtUserDetails,
    ): Promise<FtsSearchWithStats> {
        const stats: FtsSearchStats = {
            trigrams: 0,
            keptTrigrams: 0,
            estimatedCandidateRows: 0,
            candidateRows: 0,
            survivors: 0,
            topK: 0,
            candidateRowBudget: FTS_CANDIDATE_ROW_BUDGET,
        };
        const now = Date.now();
        const cms = req.cms === true;
        const limit = req.limit && req.limit > 0 ? req.limit : FTS_DEFAULT_LIMIT;
        const offset = req.offset && req.offset > 0 ? req.offset : 0;
        const k1 = req.bm25k1 ?? FTS_BM25_K1;
        const b = req.bm25b ?? FTS_BM25_B;
        const maxTrigramDocPercent = req.maxTrigramDocPercent ?? FTS_MAX_TRIGRAM_DOC_PERCENT;
        const types = req.types && req.types.length ? req.types : [DocType.Post, DocType.Tag];

        // Aux (non-Content) FTS: a single non-Content doctype with its own trigram view and a
        // strict-only path (substring + sort + group/permission filters; no BM25). Routed
        // before the Content-specific setup below, which assumes Post/Tag/Content metadata.
        if (types.length === 1) {
            const auxConfig = AUX_FTS_CONFIG[types[0]];
            if (auxConfig) return this.searchAux(req, userDetails, auxConfig, stats);
        }

        // status / draft filters are a CMS-only capability
        if (req.status && !cms)
            throw new HttpException(
                "'status' filter is only available with cms=true",
                HttpStatus.BAD_REQUEST,
            );

        // Strict mode: substring AND on title/author + order by a document field, instead
        // of fuzzy BM25 relevance. Validate the sort field against the allowlist.
        let sortSpec: { field: string; direction: "asc" | "desc" } | undefined;
        if (req.sort) {
            if (
                !FTS_SORT_FIELDS.has(req.sort.field) ||
                (req.sort.direction !== "asc" && req.sort.direction !== "desc")
            )
                throw new HttpException("invalid 'sort'", HttpStatus.BAD_REQUEST);
            sortSpec = req.sort;
        }
        const strict = req.matchAllWords === true || sortSpec != null;

        // Step 1: query trigrams
        const trigrams = generateSearchTrigrams(req.queryString);
        stats.trigrams = trigrams.length;
        if (trigrams.length === 0) return { results: [], stats };

        // Step 2: permission context (in-memory). NOTE: accessMapToGroups returns a
        // Map-typed value that is used as a plain object via property access.
        // CMS-scoped searches (cms:true) are gated by CmsView (drafts/expired visible); app/public
        // searches by View. No CmsView on any requested group → the empty groups below yield 403.
        const userViewGroups = PermissionSystem.accessMapToGroups(
            userDetails.accessMap,
            cms ? AclPermission.CmsView : AclPermission.View,
            [DocType.Post, DocType.Tag, DocType.Language],
        );

        // Per-parentType View groups as Sets for O(1) membership checks in the hot filter loop.
        const groupsByParentType: Record<string, Set<Uuid>> = {};
        for (const t of types) groupsByParentType[t] = new Set(userViewGroups[t] || []);
        if (!types.some((t) => groupsByParentType[t].size > 0))
            throw new HttpException("Forbidden", HttpStatus.FORBIDDEN);

        // Accessible languages (visibility filter on the non-CMS path)
        const langViewGroups = userViewGroups[DocType.Language] || [];
        const accessibleLanguages = new Set(
            this.languages
                .filter((lang) => (lang.memberOf as Uuid[]).some((g) => langViewGroups.includes(g)))
                .map((lang) => lang._id),
        );
        if (!cms && accessibleLanguages.size === 0)
            throw new HttpException("Forbidden", HttpStatus.FORBIDDEN);

        // Optional request filters
        const requestedTypes = new Set<string>(types);
        const requestedLanguages =
            req.languages && req.languages.length ? new Set(req.languages) : null;
        const requestedTags = req.tags && req.tags.length ? new Set(req.tags) : null;

        // Whether this user may see a document with these details, and the request's filters keep it.
        const visible = (d: FtsContentDetails): boolean => {
            // parentType / requested types
            if (!requestedTypes.has(d.parentType)) return false;

            // permission: doc's groups ∩ user's View groups for this parentType
            const groups = groupsByParentType[d.parentType];
            if (!groups || groups.size === 0) return false;
            if (!d.memberOf || !d.memberOf.some((g) => groups.has(g))) return false;

            // visibility (non-CMS): published, not scheduled, not expired, accessible language
            if (!cms) {
                if (d.status !== PublishStatus.Published) return false;
                if (d.publishDate == null || d.publishDate > now) return false;
                if (d.expiryDate != null && d.expiryDate <= now) return false;
                if (!accessibleLanguages.has(d.language)) return false;
            }

            // optional request filters (each applied only when present)
            if (requestedLanguages && !requestedLanguages.has(d.language)) return false;
            if (cms && req.status && d.status !== req.status) return false;
            if (requestedTags && !(d.parentTags || []).some((tg) => requestedTags.has(tg)))
                return false;
            if (
                req.publishedAfter != null &&
                (d.publishDate == null || d.publishDate < req.publishedAfter)
            )
                return false;
            if (
                req.publishedBefore != null &&
                (d.publishDate == null || d.publishDate > req.publishedBefore)
            )
                return false;
            if (
                req.expiresAfter != null &&
                (d.expiryDate == null || d.expiryDate < req.expiresAfter)
            )
                return false;
            if (
                req.expiresBefore != null &&
                (d.expiryDate == null || d.expiryDate > req.expiresBefore)
            )
                return false;
            return true;
        };

        // A fetched page document is returned only if its own body passes, and so does the newest
        // revision known for it: the cache can trail the change feed, or hold a conflicting
        // revision with the same number.
        const visibleNow = (doc: ContentDto): boolean =>
            visible(detailsFromDoc(doc)) && visible(this.contentCache.store(doc));

        // The index is keyed by language, so only the languages `visible` can keep are read.
        const readLanguages = cms
            ? requestedLanguages && [...requestedLanguages]
            : [...accessibleLanguages].filter(
                  (l) => !requestedLanguages || requestedLanguages.has(l),
              );

        // Step 3: corpus stats + document frequency — independent reads, run in parallel.
        const [{ docCount: N, totalTokenCount }, df] = await Promise.all([
            this.db.ftsCorpusStats(),
            this.db.ftsTrigramDf(trigrams),
        ]);
        if (N === 0) return { results: [], stats };
        const avgdl = totalTokenCount / N || 1;

        // Drop over-common trigrams
        const maxDocCount = Math.max(1, Math.floor((N * maxTrigramDocPercent) / 100));
        const usableTrigrams = trigrams.filter((t) => {
            const d = df.get(t) || 0;
            return d > 0 && d <= maxDocCount;
        });
        if (usableTrigrams.length === 0) return { results: [], stats };

        // High-df pruning: keep the most discriminative (lowest-df) trigrams within a
        // candidate-row budget. Sort rarest-first and stop before a trigram would push
        // the summed df over budget, after preserving the min-trigram recall floor.
        const rankedByDf = usableTrigrams
            .map((t) => ({ t, d: df.get(t) || 0 }))
            .sort((a, b2) => a.d - b2.d);
        let rowBudget = 0;
        const keptTrigrams: string[] = [];
        for (const { t, d } of rankedByDf) {
            if (keptTrigrams.length >= FTS_MIN_TRIGRAMS && rowBudget + d > FTS_CANDIDATE_ROW_BUDGET)
                break;
            keptTrigrams.push(t);
            rowBudget += d;
        }
        stats.keptTrigrams = keptTrigrams.length;
        stats.estimatedCandidateRows = rowBudget;
        if (keptTrigrams.length === 0) return { results: [], stats };

        // Step 4: fetch candidate rows and filter them on each document's cached details
        const candidates = await this.db.ftsTrigramCandidates(keptTrigrams, readLanguages);
        stats.candidateRows = candidates.length;
        const details = await this.contentCache.getMany([
            ...new Set(candidates.map((row) => row.docId)),
        ]);
        const perDocTf = new Map<string, Map<string, number>>();
        const accessibleDfDocs = new Map<string, Set<string>>(); // trigram → distinct surviving docIds
        // Doc-level metadata for the strict path (captured once per surviving doc).
        const perDocMeta = new Map<string, StrictMeta>();

        for (const row of candidates) {
            const d = details.get(row.docId);
            if (!d || !visible(d)) continue;

            // survivor → record tf and accessible df
            let tfMap = perDocTf.get(row.docId);
            if (!tfMap) {
                tfMap = new Map();
                perDocTf.set(row.docId, tfMap);
            }
            tfMap.set(row.trigram, row.tf);

            let dfSet = accessibleDfDocs.get(row.trigram);
            if (!dfSet) {
                dfSet = new Set();
                accessibleDfDocs.set(row.trigram, dfSet);
            }
            dfSet.add(row.docId);

            // Capture doc-level metadata once (strict path: substring match + field sort).
            if (strict && !perDocMeta.has(row.docId)) {
                perDocMeta.set(row.docId, {
                    title: d.title,
                    author: d.author,
                    publishDate: d.publishDate,
                    expiryDate: d.expiryDate,
                    updatedTimeUtc: d.updatedTimeUtc,
                });
            }
        }
        stats.survivors = perDocTf.size;
        if (perDocTf.size === 0) return { results: [], stats };

        // ---- Strict path: substring AND on title/author + field sort, over the full
        // matched set (no top-K, no BM25). Candidate gen already used the rarest-trigram
        // pruning, so matching docs are surfaced; the substring check is the precise filter.
        if (strict) {
            const words = queryWords(req.queryString);
            const matched: Array<{ docId: string; meta: StrictMeta }> = [];
            for (const [docId, meta] of perDocMeta) {
                if (req.matchAllWords) {
                    const title = normalizeText(meta.title ?? "");
                    const author = normalizeText(meta.author ?? "");
                    if (!words.every((w) => title.includes(w) || author.includes(w))) continue;
                }
                matched.push({ docId, meta });
            }
            if (sortSpec) sortStrict(matched, sortSpec.field, sortSpec.direction);
            const pageIds = matched.slice(offset, offset + limit).map((m) => m.docId);
            if (pageIds.length === 0) return { results: [], stats };

            const fetched = await this.db.getDocs(pageIds, [DocType.Content]);
            const docMap = new Map<string, ContentDto>(
                (fetched.docs as ContentDto[]).map((d) => [d._id, d]),
            );
            const results = pageIds
                .map((id) => docMap.get(id))
                .filter((d): d is ContentDto => !!d && visibleNow(d))
                .map((doc) => ({
                    docId: doc._id,
                    score: 0,
                    wordMatchScore: 0,
                    doc: stripFtsFields(doc),
                }));
            return { results, stats };
        }

        // IDF over the accessible/visible subset (distinct surviving docIds)
        const idfMap = new Map<string, number>();
        for (const t of keptTrigrams) {
            const adf = accessibleDfDocs.get(t)?.size || 0;
            if (adf > 0) idfMap.set(t, idf(N, adf));
        }

        // Step 6: pre-rank by Σ idf·tf (length-norm-free proxy), cap to top-K
        const prelim: Array<{ docId: string; proxy: number }> = [];
        for (const [docId, tfMap] of perDocTf) {
            let proxy = 0;
            for (const [t, tf] of tfMap) {
                const i = idfMap.get(t);
                if (i) proxy += i * tf;
            }
            prelim.push({ docId, proxy });
        }
        prelim.sort((a, b2) => b2.proxy - a.proxy || compareIds(a.docId, b2.docId));
        const blockStart = Math.floor(offset / FTS_TOP_K) * FTS_TOP_K;
        const blockEnd = Math.ceil((offset + limit) / FTS_TOP_K) * FTS_TOP_K;
        const topKIds = prelim.slice(blockStart, blockEnd).map((c) => c.docId);
        stats.topK = topKIds.length;

        // Step 7: full BM25 + word-match pass over the top-K. Scoring needs only each doc's
        // length and word-match text, which the scoring cache keeps, so only docs missing from it
        // are fetched here; the page's bodies are fetched after ranking.
        // NOTE: use `_all_docs` by keys (getDocs), NOT a Mango `_find` with `_id: {$in}`.
        // Mango `$in` on `_id` range-scans the primary index between the min/max id in
        // the set — with random UUIDs that scans most of the DB and is ~6x slower.
        // `_all_docs` does direct point lookups. The `fts` array is stripped from the
        // response anyway (stripFtsFields), so the client payload is lean regardless.
        const fetched = new Map<string, ContentDto>();
        const scoring = new Map<string, FtsScoringEntry>();
        const misses: Uuid[] = [];
        for (const docId of topKIds) {
            const entry = this.scoringCache.get(docId);
            if (entry) scoring.set(docId, entry);
            else misses.push(docId);
        }
        if (misses.length > 0) {
            const res = await this.db.getDocs(misses, [DocType.Content]);
            for (const doc of res.docs as ContentDto[]) {
                fetched.set(doc._id, doc);
                scoring.set(doc._id, this.scoringCache.store(doc));
            }
        }
        const words = queryWords(req.queryString);

        // Ranked a block at a time: the score tolerance is not transitive, so sorting two
        // blocks together could order the first differently from sorting it alone.
        const ranked: Array<{ docId: string; score: number; wordMatchScore: number }> = [];
        for (let i = 0; i < topKIds.length; i += FTS_TOP_K) {
            const block: typeof ranked = [];
            for (const docId of topKIds.slice(i, i + FTS_TOP_K)) {
                const entry = scoring.get(docId);
                if (!entry) continue;
                const tfMap = perDocTf.get(docId)!;
                const wm = wordMatchScoreOf(words, entry.text);
                const score = bm25Score(tfMap, entry.tokenCount || 1, idfMap, avgdl, k1, b) + wm;
                block.push({ docId, score, wordMatchScore: wm });
            }
            block.sort((a, b2) => {
                if (Math.abs(b2.score - a.score) > 0.001) return b2.score - a.score;
                return b2.wordMatchScore - a.wordMatchScore;
            });
            ranked.push(...block);
        }

        // Step 8: paginate, fetch the page bodies not fetched above, and trim the FTS index fields
        const pageStart = offset - blockStart;
        const page = ranked.slice(pageStart, pageStart + limit);
        const bodiesToFetch = page.map((r) => r.docId).filter((id) => !fetched.has(id));
        if (bodiesToFetch.length > 0) {
            const res = await this.db.getDocs(bodiesToFetch, [DocType.Content]);
            for (const doc of res.docs as ContentDto[]) fetched.set(doc._id, doc);
            // Scored from the cache but gone since (deleted before the change feed said so).
            for (const id of bodiesToFetch) if (!fetched.has(id)) this.scoringCache.delete(id);
        }
        // The page's documents were just read, so they are checked again (see `visibleNow`).
        const results = page
            .filter((r) => fetched.has(r.docId) && visibleNow(fetched.get(r.docId)))
            .map((r) => ({
                docId: r.docId,
                score: r.score,
                wordMatchScore: r.wordMatchScore,
                doc: stripFtsFields(fetched.get(r.docId)),
            }));
        return { results, stats };
    }

    /**
     * Strict-only FTS for an aux (non-Content) doctype: substring-AND on the doctype's
     * searchable fields + field sort + permission/group filtering, with no BM25/relevance.
     * Reads per-doc metadata from the doctype's trigram view (no doc loads) until the page is
     * sliced, then fetches only that page's bodies. See {@link AUX_FTS_CONFIG}.
     */
    private async searchAux(
        req: FtsSearchReqDto,
        userDetails: JwtUserDetails,
        cfg: AuxFtsConfig,
        stats: FtsSearchStats,
    ): Promise<FtsSearchWithStats> {
        const limit = req.limit && req.limit > 0 ? req.limit : FTS_DEFAULT_LIMIT;
        const offset = req.offset && req.offset > 0 ? req.offset : 0;

        // Sort: validate against this doctype's allowlist; default when unset/omitted.
        let sortSpec = cfg.defaultSort;
        if (req.sort) {
            if (
                !cfg.sortFields.has(req.sort.field) ||
                (req.sort.direction !== "asc" && req.sort.direction !== "desc")
            )
                throw new HttpException("invalid 'sort'", HttpStatus.BAD_REQUEST);
            sortSpec = req.sort;
        }

        // Query trigrams (≥3-char words only). Nothing usable ⇒ no matches.
        const trigrams = generateSearchTrigrams(req.queryString);
        stats.trigrams = trigrams.length;
        if (trigrams.length === 0) return { results: [], stats };

        // Permission: groups for this doctype only. CMS-scoped (cms:true) aux searches are gated by
        // CmsView, app/public searches by View — mirrors the Content path so the CMS only sees aux
        // results (Users/Redirects) for groups it holds CmsView on.
        const viewGroups = PermissionSystem.accessMapToGroups(
            userDetails.accessMap,
            req.cms === true ? AclPermission.CmsView : AclPermission.View,
            [cfg.docType],
        );
        const groups = new Set<Uuid>(viewGroups[cfg.docType] || []);
        if (groups.size === 0) throw new HttpException("Forbidden", HttpStatus.FORBIDDEN);

        // Explicit UI group filter (narrows within the permitted set).
        const requestedGroups = req.groups && req.groups.length ? new Set(req.groups) : null;

        // Document frequency → keep the rarest (most discriminative) trigrams within the
        // candidate-row budget. No over-common (maxTrigramDocPercent) cut: these corpora are
        // small, the substring check below is the precise filter, and there are no aux corpus
        // stats to derive a percentage from.
        const df = await this.db.ftsAuxTrigramDf(cfg.viewName, trigrams);
        const usableTrigrams = trigrams.filter((t) => (df.get(t) || 0) > 0);
        if (usableTrigrams.length === 0) return { results: [], stats };
        const rankedByDf = usableTrigrams
            .map((t) => ({ t, d: df.get(t) || 0 }))
            .sort((a, b) => a.d - b.d);
        let rowBudget = 0;
        const keptTrigrams: string[] = [];
        for (const { t, d } of rankedByDf) {
            if (keptTrigrams.length >= FTS_MIN_TRIGRAMS && rowBudget + d > FTS_CANDIDATE_ROW_BUDGET)
                break;
            keptTrigrams.push(t);
            rowBudget += d;
        }
        stats.keptTrigrams = keptTrigrams.length;
        stats.estimatedCandidateRows = rowBudget;

        // Candidate rows → first metadata per accessible doc (permission ∩ memberOf, then the
        // explicit UI group filter). Metadata is read straight from the embedded view value.
        const candidates = await this.db.ftsAuxTrigramCandidates<Record<string, any>>(
            cfg.viewName,
            keptTrigrams,
        );
        stats.candidateRows = candidates.length;
        const perDocMeta = new Map<string, Record<string, any>>();
        for (const row of candidates) {
            if (perDocMeta.has(row.docId)) continue;
            const meta = row.value;
            const memberOf: Uuid[] = meta.memberOf || [];
            if (!memberOf.some((g) => groups.has(g))) continue; // permission
            if (requestedGroups && !memberOf.some((g) => requestedGroups.has(g))) continue; // UI filter
            perDocMeta.set(row.docId, meta);
        }
        stats.survivors = perDocMeta.size;
        if (perDocMeta.size === 0) return { results: [], stats };

        // Strict substring AND over the doctype's searchable fields (aux is always strict).
        const words = queryWords(req.queryString);
        const matched: Array<{ docId: string; meta: Record<string, any> }> = [];
        for (const [docId, meta] of perDocMeta) {
            const ok = words.every((w) =>
                cfg.matchFields.some((f) => normalizeText(meta[f] ?? "").includes(w)),
            );
            if (ok) matched.push({ docId, meta });
        }
        if (matched.length === 0) return { results: [], stats };

        // Sort the full matched set, then paginate.
        sortStrict(matched, sortSpec.field, sortSpec.direction);
        const pageIds = matched.slice(offset, offset + limit).map((m) => m.docId);
        if (pageIds.length === 0) return { results: [], stats };

        // Fetch only the page's docs for the body; strip the server-only fts index field.
        const fetched = await this.db.getDocs(pageIds, [cfg.docType]);
        const docMap = new Map<string, Record<string, any>>(
            (fetched.docs as Record<string, any>[]).map((d) => [d._id, d]),
        );
        const results = pageIds
            .map((id) => docMap.get(id))
            .filter((d): d is Record<string, any> => !!d)
            .map((doc) => ({
                docId: doc._id,
                score: 0,
                wordMatchScore: 0,
                doc: stripAuxFtsFields(doc) as Partial<ContentDto>,
            }));
        return { results, stats };
    }
}

/**
 * Remove the server-only FTS index fields from a content document before sending
 * it to clients. These docs are display-only and must not be persisted on device
 * (see {@link FtsSearchResultDto}).
 */
function stripFtsFields(doc: ContentDto): Partial<ContentDto> {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { fts, ftsTokenCount, ...rest } = doc as Record<string, any>;
    return rest as Partial<ContentDto>;
}

/**
 * Remove the server-only `fts` index field from an aux-doctype (User/Redirect) document
 * before returning it. Display-only; clients must not persist it — it would otherwise pollute
 * the offline Content FTS index. (Aux docs have no `ftsTokenCount`.)
 */
function stripAuxFtsFields(doc: Record<string, any>): Record<string, any> {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { fts, ...rest } = doc;
    return rest;
}

const compareIds = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Order strict-mode matches in place by a metadata field (Content or aux doctype). Missing/
 * null values sort last (both directions); ties break by `docId`; strings compare
 * case-insensitively. Kept identical to the client's `sortByField`
 * (`shared/src/fts/ftsSearch.ts`) so a partially-synced client gets the same order whether a
 * search routes local or to this endpoint.
 */
function sortStrict(
    arr: Array<{ docId: string; meta: Record<string, any> }>,
    field: string,
    direction: "asc" | "desc",
): void {
    const dir = direction === "asc" ? 1 : -1;
    const norm = (v: unknown): any => (typeof v === "string" ? v.toLowerCase() : v);
    arr.sort((a, b) => {
        const av = norm(a.meta[field]);
        const bv = norm(b.meta[field]);
        const an = av == null;
        const bn = bv == null;
        if (an || bn) {
            if (an && bn) return a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0;
            return an ? 1 : -1; // nulls last, regardless of direction
        }
        if (av < bv) return -1 * dir;
        if (av > bv) return 1 * dir;
        return a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0;
    });
}
