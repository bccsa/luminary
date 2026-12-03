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

/** Server-created, immutable pending proposal, never a normal change-request DTO. */
export class EditorialProposalDto extends _baseDto {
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
    /** Pending proposals cannot be approved or applied in this phase. */
    @Expose()
    status: "pending";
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
