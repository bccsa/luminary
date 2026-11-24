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
    UserActivityType,
    UserActivityColor,
} from "../types";
import type { AffinityConfig } from "../recommendation/affinity";

export type Uuid = string;

export type ApiDataResponseDto = {
    docs: BaseDocumentDto[];
    version?: number;
};

export type BaseDocumentDto = {
    /** Unique document identifier within its database. */
    _id: string;
    /** Revision identifying the stored server version of the document. */
    _rev?: string;
    type: DocType | UserActivityType;
    /** Document update time in UTC milliseconds, used for sync. */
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
};

export type AutoGroupMappingsDto = ContentBaseDto & {
    type: DocType.AutoGroupMappings;
    description?: string;
    providerId?: string;
    groupIds: string[];
    conditions: AuthProviderCondition[];
};

/** What a {@link UserActivityEntry} records the user as having done. */
export type UserActivityKind = `${UserActivityType}`;

/** The names a highlight can be coloured with, as persisted. */
export type HighlightColor = `${UserActivityColor}`;

/**
 * A highlight as character offsets into a document's text. `text` is the quoted passage, used to
 * find the highlight again after the document has been edited.
 */
export type HighlightRange = {
    /** Zero-based character offset at the start of the passage. */
    start: number;
    /** Exclusive character offset at the end of the passage. */
    end: number;
    /** Display color of the highlighted passage. */
    color: HighlightColor;
    /** Quoted passage used to relocate a highlight after content edits. */
    text: string;
};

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
    type: UserActivityKind;
    /** The post the activity belongs to. */
    parentId: Uuid;
    /** The translation, for activity that applies to one translation rather than the post. */
    contentId?: Uuid;
    updatedTimeUtc: number;
    deleted?: boolean;
    /** The saved passage of a `highlighted` entry. Other types carry no payload. */
    payload?: { range: HighlightRange };
};

/**
 * Earlier server-synced envelope, retained only for compatibility conversions. Distinct from
 * {@link UserActivityEntry}, which is the legacy local side-table row shape.
 */
export type LegacyUserActivityDto = BaseDocumentDto & {
    type: DocType.UserActivity;
    activityType: UserActivityKind;
    parentId: Uuid;
    contentId?: Uuid;
    activityTimeUtc: number;
    deleted?: boolean;
    payload?: { range: HighlightRange };
};

export type BaseUserActivityDto = Pick<BaseDocumentDto, "_id" | "_rev" | "updatedTimeUtc"> & {
    /** Activity kind used to select the matching DTO. */
    type: UserActivityType;
    /** Identifier of the post this activity belongs to. */
    parentId: Uuid;
    /** Time of the user's action in UTC milliseconds, used to order conflicting changes. */
    activityTimeUtc: number;
    /** Marks a removed activity so the removal can reach other devices. */
    deleted?: boolean;
};

export type ViewedActivityDto = BaseUserActivityDto & {
    /** Identifies a viewed-post activity. */
    type: UserActivityType.Viewed;
    /** Disallowed because viewing applies to a post rather than a translation. */
    contentId?: never;
    /** Disallowed because viewing does not identify a highlighted passage. */
    range?: never;
};

export type LikedActivityDto = BaseUserActivityDto & {
    /** Identifies a liked-post activity. */
    type: UserActivityType.Liked;
    /** Disallowed because liking applies to a post rather than a translation. */
    contentId?: never;
    /** Disallowed because liking does not identify a highlighted passage. */
    range?: never;
};

export type HighlightedActivityDto = BaseUserActivityDto & {
    /** Identifies a highlighted passage. */
    type: UserActivityType.Highlighted;
    /** Identifier of the content translation containing the highlighted passage. */
    contentId: Uuid;
    /** Passage offsets, with color and quoted text omitted on removal tombstones. */
    range: Pick<HighlightRange, "start" | "end"> & Partial<Pick<HighlightRange, "color" | "text">>;
};

export type UserActivityDto = ViewedActivityDto | LikedActivityDto | HighlightedActivityDto;
