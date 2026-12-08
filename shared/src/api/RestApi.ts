import { DocType, LocalChangeDto, PublishStatus } from "../types";
import { HttpReq, type HttpStatusResponse } from "./http";
import { config } from "../config";
import { LFormData } from "../util/LFormData";
import { db } from "../db/database";
import { useDexieLiveQuery } from "../util";
import { syncLocalChanges } from "./syncLocalChanges";
import type { ApiFtsResult } from "../fts/types";
import { effectScope, type EffectScope } from "vue";
import type { EditorialProposalDetail, EditorialProposalSummary } from "../types";

/**
 * Query for the server-side full-text search endpoint (`POST /fts`).
 * Mirrors the API's `FtsSearchReqDto`. Only `queryString` is required.
 */
export type ApiFtsQuery = {
    apiVersion?: string;
    queryString: string;
    types?: Array<DocType>;
    languages?: Array<string>;
    limit?: number;
    offset?: number;
    cms?: boolean;
    tags?: Array<string>;
    /**
     * Restrict to docs whose `memberOf` intersects these group IDs. Used by the strict aux
     * (non-Content) search; applied after permission scoping (narrows only).
     */
    groups?: Array<string>;
    status?: PublishStatus;
    publishedAfter?: number;
    publishedBefore?: number;
    expiresAfter?: number;
    expiresBefore?: number;
    /** Strict mode: require every query word (≥3 chars) as a substring of the searchable fields. */
    matchAllWords?: boolean;
    /**
     * Strict mode: order by this field/direction instead of relevance. The Content path allows
     * title/publishDate/expiryDate/updatedTimeUtc; aux doctypes allow their own fields
     * (e.g. name/email/slug/lastLogin/updatedTimeUtc), validated server-side per doctype.
     */
    sort?: {
        field:
            | "title"
            | "publishDate"
            | "expiryDate"
            | "updatedTimeUtc"
            | "name"
            | "email"
            | "slug"
            | "lastLogin";
        direction: "asc" | "desc";
    };
    bm25k1?: number;
    bm25b?: number;
    maxTrigramDocPercent?: number;
};

export type ChangeRequestQuery = {
    id: number;
    doc: any;
    apiVersion?: string;
};

export type StorageStatusQuery = {
    bucketId: string;
    apiVersion: string;
};

export type StorageStatusResponse = {
    status: "connected" | "unreachable" | "unauthorized" | "not-found" | "no-credentials";
    message?: string;
};

/**
 * The bucket's S3 credentials and public base URL, shaped for the local media
 * encoder's session request so it can be forwarded without reshaping.
 */
export type EncoderConfigResponse = {
    s3: {
        endPoint: string;
        port: number;
        useSSL: boolean;
        bucket: string;
        accessKey: string;
        secretKey: string;
    };
    publicBaseUrl: string;
    /** Mirrors the encoder's session-body fields, so callers forward them unchanged. */
    encryption: { required: boolean };
    byteRange?: boolean;
    byteRangeMaxFileSizeMB?: number;
    audioByteRangeMaxFileSizeMB?: number;
    byteRangeBlockSeconds?: number;
};

/**
 * A sidecar payload for one (parent, sidecarType) pair. `data`'s shape depends on
 * `sidecarType` — for `"hlsEncryptionKey"` it is `{ maskedKeyHex: string }`, masked
 * against `sidecarId` (self-inverse XOR, see `unmaskKeyHex`).
 */
export type SidecarResponse = {
    sidecarId: string;
    parentId: string;
    sidecarType: string;
    data: unknown;
};

class RestApi {
    private http: HttpReq<any>;
    private scope: EffectScope;
    /**
     * Create a new REST API client instance
     * @param options - Options
     */
    constructor() {
        if (!config) {
            throw new Error("The REST API connection requires options object");
        }
        if (!config.apiUrl) {
            throw new Error("The REST API connection requires an API URL");
        }

        this.http = new HttpReq(config.apiUrl || "");

        // The client is constructed outside any component, so the Dexie subscription
        // needs a scope of its own to be disposable — without one it can never be
        // unsubscribed and leaks for the lifetime of the process.
        this.scope = effectScope(true);
        this.scope.run(() => {
            const localChanges = useDexieLiveQuery(
                () => db.localChanges.toArray() as unknown as Promise<LocalChangeDto[]>,
                { initialValue: [] as unknown as LocalChangeDto[] },
            );
            syncLocalChanges(localChanges);
        });
    }

    /** Tears down the local-changes subscription. Called when the singleton is replaced. */
    dispose() {
        this.scope.stop();
    }

    /**
     * Server-side full-text search (`POST /fts`). Returns `undefined` on an HTTP error
     * (4xx/5xx; 5xx also raises the `serverError` ref) and throws on a network failure.
     */
    async fts(query: ApiFtsQuery): Promise<ApiFtsResult[] | undefined> {
        query.apiVersion = "0.0.0";
        return await this.http.post("fts", query);
    }

    async changeRequest(query: ChangeRequestQuery | FormData) {
        if (query instanceof LFormData) {
            (query as LFormData).append("apiVersion", "0.0.0");
        }
        (query as ChangeRequestQuery).apiVersion = "0.0.0";
        return await this.http.post("changerequest", query);
    }

    /** Lists permission-filtered proposals without adding them to the local document store. */
    async listEditorialProposals(
        cursor?: string,
    ): Promise<{ proposals: EditorialProposalSummary[]; nextCursor?: string }> {
        return this.http.getWithQueryParams(
            "editorial-proposals",
            { apiVersion: "0.0.0", limit: "20", ...(cursor ? { cursor } : {}) },
            { throwOnError: true },
        );
    }

    /** Reads complete proposal text for review, with optional bounded follow-up pages. */
    async getEditorialProposal(id: string, textPage = 0): Promise<EditorialProposalDetail> {
        return this.http.getWithQueryParams(
            `editorial-proposals/${encodeURIComponent(id)}`,
            {
                apiVersion: "0.0.0",
                textPage: String(textPage),
                ...(textPage === 0 ? { fullText: "true" } : {}),
            },
            { throwOnError: true },
        );
    }

    /** Sends an immediate, version-checked decision; failures are never queued as offline edits. */
    async reviewEditorialProposal(
        id: string,
        version: string,
        decision: "apply" | "reject",
        comment = "",
        confirmSourceRemoval = false,
    ): Promise<EditorialProposalSummary> {
        return this.http.post(
            `editorial-proposals/${encodeURIComponent(id)}/review`,
            {
                apiVersion: "0.0.0",
                version,
                decision,
                comment,
                ...(confirmSourceRemoval ? { confirmSourceRemoval: true } : {}),
            },
            { throwOnError: true },
        );
    }

    async getStorageStatus(bucketId: string): Promise<StorageStatusResponse | undefined> {
        return await this.http.getWithQueryParams("storage/storagestatus", {
            bucketId,
            apiVersion: "0.0.0",
        });
    }

    /**
     * Fetches one parent's sidecar payload — data that must never replicate, such as
     * an HLS decryption key. `cms: true` asks under `CmsView`. `undefined` covers
     * both "no such sidecar" and "not yours to see". See ADR 0019.
     */
    async getSidecar(
        parentId: string,
        sidecarType: string,
        opts: { cms?: boolean } = {},
    ): Promise<SidecarResponse | undefined> {
        return await this.http.getWithQueryParams("sidecar", {
            parentId,
            sidecarType,
            ...(opts.cms ? { cms: "true" } : {}),
            apiVersion: "0.0.0",
        });
    }

    /**
     * `getSidecar` with the response status kept, for a caller that must tell "not yours to
     * see" apart from a failed request.
     */
    async getSidecarWithStatus(
        parentId: string,
        sidecarType: string,
        opts: { cms?: boolean } = {},
    ): Promise<HttpStatusResponse<SidecarResponse>> {
        return await this.http.getWithStatus<SidecarResponse>("sidecar", {
            parentId,
            sidecarType,
            ...(opts.cms ? { cms: "true" } : {}),
            apiVersion: "0.0.0",
        });
    }

    /**
     * Fetch the encode destination for a media bucket. Requires Assign permission on
     * the bucket, since the response carries credentials that can write to it.
     */
    /**
     * `parentId` asks for an edit of that post's or tag's existing video: the API then
     * also checks the caller may edit it, and that the bucket is the one it uses.
     */
    async getEncoderConfig(
        bucketId: string,
        parentId?: string,
    ): Promise<EncoderConfigResponse | undefined> {
        return await this.http.getWithQueryParams("storage/encoderconfig", {
            bucketId,
            apiVersion: "0.0.0",
            ...(parentId ? { parentId } : {}),
        });
    }
}

let rest: RestApi;

/**
 * Returns a singleton instance of the REST client class. The api URL, token and CMS flag is only used when calling the function for the first time.
 * @param options - Socket connection options
 */
export function getRest(
    options: {
        /**
         * If true, the singleton instance of the REST client will be reset
         */
        reset?: boolean;
    } = { reset: false },
): RestApi {
    if (rest && !options.reset) return rest;

    rest?.dispose();
    rest = new RestApi();

    return rest;
}
