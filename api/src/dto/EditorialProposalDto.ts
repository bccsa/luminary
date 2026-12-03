import { Expose } from "class-transformer";
import { DocType } from "../enums";
import { _baseDto } from "./_baseDto";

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
export class EditorialProposalDto extends _baseDto {
    /** Missing on existing text-edit proposals; identifies the structural workflow. */
    @Expose()
    kind?: "regroup_translation";
    /** Immutable move plan and the eventual conditional cleanup outcome. */
    @Expose()
    regroup?: RegroupingData;
    /** Internal discriminator, excluded from ordinary reads and replication. */
    @Expose()
    type: DocType.EditorialProposal;
    /** Identity provider that received the proposal. */
    @Expose()
    providerId: string;
    /** Linked Luminary user who submitted the proposal. */
    @Expose()
    createdBy: string;
    /** Server submission time in milliseconds since the Unix epoch. */
    @Expose()
    createdTimeUtc: number;
    /** Review lifecycle; applying may be retried after an interrupted request. */
    @Expose()
    status: "pending" | "applying" | "applied" | "rejected";
    /** Luminary editor who reviewed the proposal. */
    @Expose()
    reviewedBy?: string;
    /** Server review time in milliseconds since the Unix epoch. */
    @Expose()
    reviewedTimeUtc?: number;
    /** Optional explanation of the review decision. */
    @Expose()
    reviewComment?: string;
    /** Existing Content document to which the proposed edits belong. */
    @Expose()
    targetId: string;
    /** Article parent at submission, retained for access and conflict checks. */
    @Expose()
    parentId: string;
    /** Translation language at submission. */
    @Expose()
    language: string;
    /** Parent groups at submission, also required when reading old proposed text. */
    @Expose()
    memberOf: string[];
    /** Language groups at submission, also required when reading old proposed text. */
    @Expose()
    languageGroups: string[];
    /** Editable document version supplied by the submitting client. */
    @Expose()
    baseVersion: string;
    /** Fingerprint of the target, parent, language scope and database revisions. */
    @Expose()
    baseFingerprint: string;
    /** Full payload digest used to recognize an identical retry safely. */
    @Expose()
    requestHash: string;
    /** Editor-supplied explanation, treated as untrusted document data. */
    @Expose()
    reason: string;
    /** Before and after values for changed fields only. */
    @Expose()
    changes: Partial<Record<EditorialField, EditorialFieldChange>>;
    /** Names of the changed fields, available without loading article bodies. */
    @Expose()
    changedFields: EditorialField[];
    /** Conservative changed-character estimate, not an approval decision. */
    @Expose()
    changedCharacters: number;
    /** Published content needs live-change review regardless of edit size. */
    @Expose()
    impact: "draft" | "published";
}
