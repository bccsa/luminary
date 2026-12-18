/* -------------------------------------------------------
 * This file contains central types and enumerators
 * ------------------------------------------------------- */

/**
 * Database unique document ID
 */
export type Uuid = string;

/**
 * Document types
 */
export enum DocType {
    Post = "post",
    Content = "content",
    Tag = "tag",
    User = "user",
    Language = "language",
    Redirect = "redirect",
    Group = "group",
    Change = "change",
    DeleteCmd = "deleteCmd",
    Storage = "storage",
    Crypto = "crypto",
    AuthProvider = "authProvider",
    AutoGroupMappings = "autoGroupMappings",
    // CMS-editable global baseline affinity profile (singleton). Delivered at
    // login to seed a client-local recommendation profile (cold start).
    DefaultAffinity = "defaultAffinity",
    Sidecar = "sidecar",
    /** Reserved internal type so stored editorial proposals stay excluded from content reads. */
    EditorialProposal = "editorialProposal",
}

/**
 * Discriminator for the SidecarDto `data` payload shape.
 */
export enum SidecarType {
    HlsEncryptionKey = "hlsEncryptionKey",
}

/**
 * Acl permissions
 */
export enum AclPermission {
    /**
     * Access to view documents
     */
    View = "view",

    /**
     * Access to edit documents
     */
    Edit = "edit",

    /**
     * Access to delete documents
     */
    Delete = "delete",

    /**
     * Access to assign tags to documents
     */
    Assign = "assign",

    /**
     * Access to translate documents
     */
    Translate = "translate",

    /**
     * Access to publish documents
     */
    Publish = "publish",

    /**
     * Access to share published content from the app (share sheet / social links)
     */
    Share = "share",

    /**
     * Access to download published media for offline use in the native apps
     */
    Download = "download",

    /**
     * Access to view documents in the CMS, including drafts and expired content.
     * Gates all CMS-scoped (cms:true) reads/sync; the app uses plain View (published only).
     */
    CmsView = "cmsView",

    /**
     * Access to documents through the MCP server (AI clients such as Claude or ChatGPT), with the
     * same visibility as CmsView. Never granted implicitly; granting it implies CmsView.
     */
    McpView = "mcpView",
}

/**
 * Acknowledge status used in ChangeAckDto
 */
export enum AckStatus {
    Accepted = "accepted",
    Rejected = "rejected",
}

/**
 * Publish status used in Content documents
 */
export enum PublishStatus {
    Published = "published",
    Draft = "draft",
}

/**
 * Tag Type used in Tag documents
 */
export enum TagType {
    Category = "category",
    Topic = "topic",
    AudioPlaylist = "audioPlaylist",
}

/**
 * Post Type used in Post documents
 */
export enum PostType {
    Blog = "blog",
    Page = "page",
}

/**
 * Redirect Type used in Redirect Documents
 */
export enum RedirectType {
    Permanent = "permanent",
    Temporary = "temporary",
}

/**
 * Delete command reason
 */
export enum DeleteReason {
    Deleted = "deleted",
    PermissionChange = "permissionChange",
    StatusChange = "statusChange",
    /**
     * A content slug was renamed and no redirect took the old slug's place. The SSG
     * must delete the old slug's static file, but the content doc itself is still
     * live — so clients must NOT evict it (unlike `Deleted`). Clients ignore this
     * reason in `validateDeleteCommand`; only the SSG delete-queue acts on `cmd.slug`.
     */
    SlugChange = "slugChange",
}

/**
 * Storage Type used in Storage documents
 */
export enum StorageType {
    Image = "image",
    Media = "media",
}
