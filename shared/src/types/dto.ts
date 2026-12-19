import type {
    DocType,
    TagType,
    PublishStatus,
    PostType,
    RedirectType,
    DeleteReason,
    StorageType,
    AclPermission,
    AckStatus,
    SidecarType,
} from "../types";
import type { AffinityConfig } from "../recommendation/affinity";

export type Uuid = string;

export type ApiDataResponseDto = {
    docs: BaseDocumentDto[];
    version?: number;
};

export type BaseDocumentDto = {
    _id: string;
    _rev?: string;
    type: DocType;
    updatedTimeUtc: number;
    memberOf?: Uuid[];
    docType?: DocType;
    acl?: GroupAclEntryDto[];
    parentType?: DocType;
    parentId?: Uuid;
    tags?: Uuid[];
    pinned?: number;
    language?: Uuid;
    tagType?: TagType;
    parentTagType?: TagType;
    parentTags?: Uuid[];
    parentPinned?: number;
    deleteReq?: number;
    updatedBy?: string;
};

export type GroupAclEntryDto = {
    type: DocType;
    groupId: Uuid;
    permission: AclPermission[];
};

export type DeleteCmdDto = BaseDocumentDto & {
    docId: Uuid;
    docType: DocType;
    deleteReason: DeleteReason;
    memberOf?: Uuid[];
    newMemberOf?: Uuid[];
    /** Language ID of the deleted content document (only set for Content DeleteCmds). */
    language?: Uuid;
    /** Slug of the deleted document (only set for Content/Redirect DeleteCmds). */
    slug?: string;
};

export type ContentBaseDto = BaseDocumentDto & {
    memberOf: Uuid[];
};

/**
 * CMS-editable global baseline affinity profile (singleton, fixed `_id` —
 * see `DEFAULT_AFFINITY_ID`). This is a normal group-scoped/permissioned doc
 * edited by CMS admins via the standard change-request path. Its affinity map is
 * delivered at login only to seed a previously unused client-local profile.
 *
 * `config`, if present, holds the CMS-editable affinity engine tuning knobs (see
 * `AffinityConfig` in `recommendation/affinity.ts`) — falls back to
 * `DEFAULT_AFFINITY_CONFIG` when absent. Delivered the same way as `affinity`, via
 * `clientConfig`.
 */
export type DefaultAffinityDto = ContentBaseDto & {
    type: DocType.DefaultAffinity;
    affinity: AffinityMap;
    config?: AffinityConfig;
};

export type LanguageDto = ContentBaseDto & {
    type: DocType.Language;
    languageCode: string;
    name: string;
    default?: number;
    translations: Record<string, string>;
    averageReadingSpeed?: number;
};

export type UserDto = ContentBaseDto & {
    type: DocType.User;
    email: string;
    name: string;
    lastLogin?: number;
    /** @deprecated */
    userId?: string;
    providerId?: string;
    externalUserId?: string;
    /** Server-set trigram FTS index (name + email) for strict server-side search. */
    fts?: string[];
};

/** tag id → affinity score (0..1), time-decayed. */
export type AffinityMap = Record<Uuid, number>;

export type ContentDto = ContentBaseDto & {
    /** Server-owned former article IDs, so saved reader activity survives regrouping. */
    previousParentIds?: Uuid[];
    /** Server-owned receipt for recovering an interrupted editorial approval. */
    editorialApproval?: { proposalId: string; reviewedBy: string; reviewedTimeUtc: number };
    parentId: Uuid;
    language: Uuid;
    status: PublishStatus;
    title: string;
    slug: string;
    publishDate?: number;
    expiryDate?: number;
    localisedImage?: Uuid;
    audio?: Uuid;
    video?: Uuid;
    author?: string;
    summary?: string;
    text?: string;
    seoTitle?: string;
    seoString?: string;
    parentType?: DocType;
    parentTags: Uuid[];
    parentImageData?: ImageDto;
    parentTagType?: TagType;
    parentPostType?: PostType;
    parentPublishDateVisible?: boolean;
    parentShowComingSoon?: boolean;
    parentAlwaysOffline?: boolean;
    parentPinned?: number;
    parentUseVerticalTileLayout?: boolean;
    /** Drives the jsonLD author @type: "org" = Organization, "person"/undefined = Person. Mirrors parent authorType. */
    parentAuthorType?: "person" | "org";
    parentLinkDates?: boolean;
    parentTaggedDocs?: Uuid[];
    availableTranslations?: Uuid[];
    parentImageBucketId?: Uuid;
    parentMedia?: MediaDto;
    parentMediaBucketId?: Uuid;
    fts?: string[];
    ftsTokenCount?: number;
    copyright?: string;
    wordCount?: number;
    statusChangeDeleteCmdId?: Uuid;
    /** Server-set history of past slugs this doc was published under. Reserved for future ISR/SSG use. */
    previousSlugs?: string[];
};

export type ContentParentDto = ContentBaseDto & {
    imageData?: ImageDto;
    tags: Uuid[];
    publishDateVisible: boolean;
    showComingSoon?: boolean;
    alwaysOffline?: boolean;
    imageBucketId?: Uuid;
    media?: MediaDto;
    mediaBucketId?: Uuid;
    useVerticalTileLayout?: boolean;
    /** Drives the jsonLD author @type: "org" = Organization, "person"/undefined = Person (default). */
    authorType?: "person" | "org";
    linkDates?: boolean;
};

export type PostDto = ContentParentDto & {
    postType: PostType;
};

export type TagDto = ContentParentDto & {
    tagType: TagType;
    pinned: number;
    taggedDocs?: Uuid[]; // This field is set by the API
    useVerticalTileLayout?: boolean;
};

export type GroupDto = BaseDocumentDto & {
    type: DocType.Group;
    name: string;
    acl: GroupAclEntryDto[];
};

export type ImageDto = {
    fileCollections: ImageFileCollectionDto[];
    uploadData?: ImageUploadDto[];
    duplicate?: boolean;
};

export type ImageFileCollectionDto = {
    aspectRatio: number;
    imageFiles: ImageFileDto[];
    /**
     * Base64-encoded ThumbHash of this collection's image — a ~25-byte blurred preview the client
     * decodes and shows instantly (offline-safe) while the full image loads. Server-set.
     */
    thumbHash?: string;
};

export type ImageFileDto = {
    width: number;
    height: number;
    filename: string;
};

export type ImageUnprocessedDto = {
    fileIndex: string;
    preset: string;
    filename?: string;
};

export type ImageUploadDto = {
    fileData: ArrayBuffer;
    preset: string;
    filename?: string;
};

export type S3CredentialDto = {
    endpoint: string;
    bucketName: string;
    accessKey: string;
    secretKey: string;
};

/**
 * Encode settings a media bucket applies to every encode written into it.
 * All optional: an absent field means the encoder's own default.
 */
export type MediaEncodeSettingsDto = {
    /** Encrypt the HLS output with AES-128. Absent = encrypted. */
    encrypted?: boolean;
    /** Byte-range HLS: one chunk file per rendition, split at chunkSizeMB. Absent = on. */
    byteRange?: boolean;
    /** Max size of one byte-range chunk file in MB, video and audio alike. Absent = encoder default. */
    chunkSizeMB?: number;
    /**
     * Seconds of content per block in byte-range chunks (0 to 600); within a block each stream's
     * segments sit together, so an offline download needs fewer requests. 0 = off. Absent = encoder default.
     */
    blockSeconds?: number;
};

export type StorageDto = ContentBaseDto & {
    name: string;
    mimeTypes: string[];
    publicUrl: string;
    storageType: StorageType;
    credential?: S3CredentialDto;
    credential_id?: string;
    /** Only meaningful on media buckets. */
    mediaEncoderSettings?: MediaEncodeSettingsDto;
};

export type CryptoDto = BaseDocumentDto & {
    data: any;
};

/**
 * The masked AES-128 key for an HLS collection. XOR-masked with
 * SHA-256(sidecar _id)[0..15] so the stored form is not the raw key.
 * Mirrored from api/src/sidecar/hlsEncryptionKey.ts.
 */
export type HlsEncryptionKeyData = {
    /** AES-128 key, hex, XOR-masked with SHA-256(sidecar _id)[0..15]. */
    maskedKeyHex: string;
};

/**
 * A payload that belongs to a Post / Tag but is never replicated to clients. The
 * only read path is GET /sidecar. `data`'s shape is determined by `sidecarType`;
 * `unknown` forces consumers to narrow. Mirrored from api/src/dto/SidecarDto.ts.
 */
export type SidecarDto = ContentBaseDto & {
    type: DocType.Sidecar;
    parentId: Uuid;
    parentType: DocType.Post | DocType.Tag;
    sidecarType: SidecarType;
    data: unknown;
};

export type MediaDto = {
    hlsUrl?: string;
    hlsKey_id?: Uuid;
    hlsKey?: string;
    /** Write-only: delete the files in storage along with the document. */
    deleteFiles?: boolean;
};

export type ChangeReqDto = {
    doc: BaseDocumentDto;
};

export type ChangeReqAckDto = {
    ack: AckStatus;
    message?: string;
    warnings?: string[];
    info?: string[];
    docs?: any[];
};

export type LocalChangeDto = {
    id: number;
    doc: BaseDocumentDto;
    docId: Uuid;
};

export type RedirectDto = ContentBaseDto & {
    redirectType: RedirectType;
    slug: string;
    toSlug?: string;
    /** Server-set trigram FTS index (slug + toSlug) for strict server-side search. */
    fts?: string[];
};

/**
 * This type is an exact copy of the API's DbQueryResult, which is passed to the client when querying the Search API endpoint
 */
export type ApiQueryResult<T> = {
    docs: Array<T>;
    warnings?: Array<string>;
    version?: number;
    blockStart?: number;
    blockEnd?: number;
    group?: string;
    type?: DocType;
    contentOnly?: boolean;
};

export type AuthProviderCondition = {
    type: "authenticated" | "claimEquals" | "claimIn";
    claimPath?: string;
    value?: string | string[];
    values?: string[];
};

export type AuthProviderDto = BaseDocumentDto & {
    type: DocType.AuthProvider;
    displayName?: string;
    domain: string;
    audience: string;
    clientId: string;
    userFieldMappings?: {
        externalUserId?: string;
        email?: string;
        name?: string;
    };
    label?: string;
    icon?: string;
    backgroundColor?: string;
    textColor?: string;
    iconOpacity?: number;
    sortIndex?: number;
    imageBucketId?: Uuid;
    imageData?: ImageDto;
    /** MCP server settings (AI clients such as Claude or ChatGPT) */
    mcp?: McpProviderConfig;
};

/** Per-provider MCP server settings; validated by the API on save. */
export type McpProviderConfig = {
    enabled: boolean;
    /** Canonical MCP URL (`<api>/mcp/<providerId>`); the IdP API identifier must match it exactly */
    resourceUrl?: string;
    /** Optional allowlist of OAuth client IDs (pre-registered clients only) */
    allowedClientIds?: string[];
    /** CMS base URL, used for links in MCP tool results */
    cmsUrl?: string;
};

export type AutoGroupMappingsDto = ContentBaseDto & {
    type: DocType.AutoGroupMappings;
    description?: string;
    providerId?: string;
    groupIds: string[];
    conditions: AuthProviderCondition[];
};

/** What a {@link UserActivityEntry} records the user as having done. */
export type UserActivityType = "viewed" | "liked" | "highlighted";

/** The names a highlight can be coloured with, as persisted. */
export type HighlightColor = "yellow" | "green" | "blue" | "pink" | "purple";

/**
 * A highlight as character offsets into a document's text. `text` is the quoted passage, used to
 * find the highlight again after the document has been edited.
 */
export type HighlightRange = { start: number; end: number; color: HighlightColor; text: string };

/**
 * A row in the `userActivity` side table: one thing the user did to a document. Kept apart from
 * `docs` because it is the user's own record rather than a copy of server data, so syncing,
 * revocation and expiry never touch it, and {@link Database.purge} deliberately leaves it.
 *
 * The `_id` is deterministic (`<type>:<id>`), so the same activity yields the same row on every
 * device. Removing an activity sets `deleted` instead of deleting the row, so the removal can be
 * merged by `updatedTimeUtc` rather than lost.
 */
export type UserActivityEntry = {
    _id: string;
    type: UserActivityType;
    /** The post the activity belongs to. */
    parentId: Uuid;
    /** The translation, for activity that applies to one translation rather than the post. */
    contentId?: Uuid;
    updatedTimeUtc: number;
    deleted?: boolean;
    /** The passages a `highlighted` entry saved. Other types carry no payload. */
    payload?: { ranges: HighlightRange[] };
};

/** Translation fields allowed in a proposal; publication and ownership are excluded. */
export type EditorialField =
    "title" | "summary" | "author" | "text" | "slug" | "seoTitle" | "seoString";

export type EditorialFieldChange = {
    /** Stored value at submission; null means the field was absent. */
    before: string | null;
    /** Sanitized value proposed by the editor. */
    after: string;
};

/** Compact snapshot of the settings a translation inherits from an article. */
export type RegroupArticleSettings = {
    /** Article identifier, unchanged for the translations already attached to it. */
    id: string;
    /** Visibility groups the article belongs to. */
    groups: string[];
    /** Tags inherited by its translations. */
    tags: string[];
    /** Inherited layout settings shown to the reviewer. */
    layout: Record<string, boolean | string>;
};

export type RegroupingData = {
    /** Destination article containing the matching English translation. */
    destinationId: string;
    /** Specific English translation selected as the reference. */
    referenceId: string;
    /** Reference language identifier. */
    referenceLanguage: string;
    /** Original reference-language groups required to inspect the proposal. */
    referenceGroups: string[];
    /** Original article revision used for conditional empty-parent cleanup. */
    sourceRevision: string;
    /** Source translation title at submission. */
    sourceTitle: string;
    /** English reference title at submission. */
    referenceTitle: string;
    /** Original article settings, preserved after optional source deletion. */
    source: RegroupArticleSettings;
    /** Destination settings reviewed before applying the move. */
    destination: RegroupArticleSettings;
    /** Whether the moved translation will inherit different article-level images. */
    sharedImageChanges: boolean;
    /** Whether the editor is asked to approve safe removal of an empty source. */
    deleteEmptySource: boolean;
    /** Final source cleanup outcome; the translation move may succeed while the parent is retained. */
    cleanup?: "deleted" | "retained";
    /** Human-readable explanation of the cleanup outcome. */
    cleanupReason?: string;
};

/** Server-created proposal; its suggested values stay immutable during review. */
export type EditorialProposalDto = BaseDocumentDto & {
    /** Missing on existing text-edit proposals; identifies the structural workflow. */
    kind?: "regroup_translation";
    /** Immutable move plan and the eventual conditional cleanup outcome. */
    regroup?: RegroupingData;
    /** Internal discriminator, excluded from ordinary reads and replication. */
    type: DocType.EditorialProposal;
    /** Identity provider that received the proposal. */
    providerId: string;
    /** Linked Luminary user who submitted the proposal. */
    createdBy: string;
    /** Server submission time in milliseconds since the Unix epoch. */
    createdTimeUtc: number;
    /** Review lifecycle; applying may be retried after an interrupted request. */
    status: "pending" | "applying" | "applied" | "rejected";
    /** Luminary editor who reviewed the proposal. */
    reviewedBy?: string;
    /** Server review time in milliseconds since the Unix epoch. */
    reviewedTimeUtc?: number;
    /** Optional explanation of the review decision. */
    reviewComment?: string;
    /** Existing Content document to which the proposed edits belong. */
    targetId: string;
    /** Article parent at submission, retained for access and conflict checks. */
    parentId: string;
    /** Translation language at submission. */
    language: string;
    /** Parent groups at submission, also required when reading old proposed text. */
    memberOf: string[];
    /** Language groups at submission, also required when reading old proposed text. */
    languageGroups: string[];
    /** Editable document version supplied by the submitting client. */
    baseVersion: string;
    /** Fingerprint of the target, parent, language scope and database revisions. */
    baseFingerprint: string;
    /** Full payload digest used to recognize an identical retry safely. */
    requestHash: string;
    /** Editor-supplied explanation, treated as untrusted document data. */
    reason: string;
    /** Before and after values for changed fields only. */
    changes: Partial<Record<EditorialField, EditorialFieldChange>>;
    /** Names of the changed fields, available without loading article bodies. */
    changedFields: EditorialField[];
    /** Conservative changed-character estimate, not an approval decision. */
    changedCharacters: number;
    /** Published content needs live-change review regardless of edit size. */
    impact: "draft" | "published";
};

/** Public metadata returned by the dedicated proposal endpoints. */
export type EditorialProposalSummary = Pick<
    EditorialProposalDto,
    | "status"
    | "targetId"
    | "parentId"
    | "language"
    | "createdBy"
    | "createdTimeUtc"
    | "reason"
    | "baseVersion"
    | "changedFields"
    | "changedCharacters"
    | "impact"
    | "reviewedBy"
    | "reviewedTimeUtc"
    | "reviewComment"
> & {
    /** Structural workflow discriminator, absent on ordinary translation edits. */
    kind?: "regroup_translation";
    /** Regrouping plan reviewed before a structural change. */
    regroup?: Omit<RegroupingData, "sourceRevision">;
    /** Proposal UUID, distinct from the article and translation IDs. */
    id: string;
    /** Current article title, displayed as plain text. */
    title: string;
    /** Article subtype used when linking to the editor. */
    postType?: PostType;
    /** Language code used when linking to the editor. */
    languageCode?: string;
    /** Human-readable language name. */
    languageName?: string;
    /** Conditional token required on review decisions. */
    reviewVersion: string;
    /** Whether the original article context has changed before application. */
    stale: boolean;
    /** Whether the proposal edit was applied successfully. */
    applied: boolean;
    /** Server guidance about the current workflow state. */
    nextStep: string;
    /** Whether the verified CMS editor may apply this proposal now. */
    canApply?: boolean;
    /** Whether the verified CMS editor may reject this proposal now. */
    canReject?: boolean;
    /** Optional follow-up guidance after a completed edit. */
    warning?: string;
};

export type EditorialProposalDetail = EditorialProposalSummary & {
    /** Before/after values of changed non-body fields. */
    changes: Partial<Record<EditorialField, EditorialFieldChange>>;
    /** One page of changed body HTML; concatenate fragments in order for the complete diff. */
    text?: {
        page: number;
        totalPages: number;
        format: "html-fragment";
        before: string | null;
        after: string;
    };
};
