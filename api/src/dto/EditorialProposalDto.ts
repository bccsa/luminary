import { Expose, Type } from "class-transformer";
import {
    ArrayMaxSize,
    ArrayNotEmpty,
    ArrayUnique,
    Equals,
    IsArray,
    IsBoolean,
    IsDefined,
    IsIn,
    IsInt,
    IsNotEmpty,
    IsObject,
    IsOptional,
    IsString,
    Matches,
    MaxLength,
    Min,
    ValidateBy,
    ValidateIf,
    ValidateNested,
} from "class-validator";
import { DocType } from "../enums";
import { _baseDto } from "./_baseDto";

/** Translation fields allowed in a proposal; publication and ownership are excluded. */
const EDITORIAL_FIELDS = [
    "title",
    "summary",
    "author",
    "text",
    "slug",
    "seoTitle",
    "seoString",
] as const;
export type EditorialField = (typeof EDITORIAL_FIELDS)[number];

export class EditorialFieldChange {
    /** Stored value at submission; null means the field was absent. */
    @ValidateIf((_object, value) => value !== null)
    @IsString()
    @Expose()
    before: string | null;
    /** Sanitized value proposed by the editor. */
    @IsString()
    @Expose()
    after: string;
}

/** Optional before/after values for the supported translation fields only. */
export class EditorialChangesDto {
    /** Proposed change to the translation's title. */
    @ValidateIf((_object, value) => value !== undefined)
    @IsDefined()
    @IsObject()
    @ValidateNested()
    @Type(() => EditorialFieldChange)
    @Expose()
    title?: EditorialFieldChange;

    /** Proposed change to the translation's summary. */
    @ValidateIf((_object, value) => value !== undefined)
    @IsDefined()
    @IsObject()
    @ValidateNested()
    @Type(() => EditorialFieldChange)
    @Expose()
    summary?: EditorialFieldChange;

    /** Proposed change to the translation's author. */
    @ValidateIf((_object, value) => value !== undefined)
    @IsDefined()
    @IsObject()
    @ValidateNested()
    @Type(() => EditorialFieldChange)
    @Expose()
    author?: EditorialFieldChange;

    /** Proposed change to the translation's text. */
    @ValidateIf((_object, value) => value !== undefined)
    @IsDefined()
    @IsObject()
    @ValidateNested()
    @Type(() => EditorialFieldChange)
    @Expose()
    text?: EditorialFieldChange;

    /** Proposed change to the translation's slug. */
    @ValidateIf((_object, value) => value !== undefined)
    @IsDefined()
    @IsObject()
    @ValidateNested()
    @Type(() => EditorialFieldChange)
    @Expose()
    slug?: EditorialFieldChange;

    /** Proposed change to the translation's seoTitle. */
    @ValidateIf((_object, value) => value !== undefined)
    @IsDefined()
    @IsObject()
    @ValidateNested()
    @Type(() => EditorialFieldChange)
    @Expose()
    seoTitle?: EditorialFieldChange;

    /** Proposed change to the translation's seoString. */
    @ValidateIf((_object, value) => value !== undefined)
    @IsDefined()
    @IsObject()
    @ValidateNested()
    @Type(() => EditorialFieldChange)
    @Expose()
    seoString?: EditorialFieldChange;
}

/** Compact snapshot of the settings a translation inherits from an article. */
export class RegroupArticleSettings {
    /** Article identifier, unchanged for the translations already attached to it. */
    @IsString()
    @IsNotEmpty()
    @Expose()
    id: string;
    /** Visibility groups the article belongs to. */
    @ArrayNotEmpty()
    @IsArray()
    @IsString({ each: true })
    @IsNotEmpty({ each: true })
    @Expose()
    groups: string[];
    /** Tags inherited by its translations. */
    @IsArray()
    @IsString({ each: true })
    @IsNotEmpty({ each: true })
    @Expose()
    tags: string[];
    /** Inherited layout settings shown to the reviewer. */
    @IsObject()
    @ValidateBy({
        name: "isEditorialLayout",
        validator: {
            validate: (value: unknown) =>
                value !== null &&
                typeof value === "object" &&
                !Array.isArray(value) &&
                Object.values(value).every(
                    (entry) => typeof entry === "boolean" || typeof entry === "string",
                ),
            defaultMessage: () => "layout must contain only boolean or string settings",
        },
    })
    @Expose()
    layout: Record<string, boolean | string>;
}

export class RegroupingData {
    /** Destination article containing the matching English translation. */
    @IsString()
    @IsNotEmpty()
    @Expose()
    destinationId: string;
    /** Specific English translation selected as the reference. */
    @IsString()
    @IsNotEmpty()
    @Expose()
    referenceId: string;
    /** Reference language identifier. */
    @IsString()
    @IsNotEmpty()
    @Expose()
    referenceLanguage: string;
    /** Original reference-language groups required to inspect the proposal. */
    @ArrayNotEmpty()
    @IsArray()
    @IsString({ each: true })
    @IsNotEmpty({ each: true })
    @Expose()
    referenceGroups: string[];
    /** Original article revision used for conditional empty-parent cleanup. */
    @IsString()
    @IsNotEmpty()
    @Expose()
    sourceRevision: string;
    /** Source translation title at submission. */
    @IsString()
    @MaxLength(500)
    @Expose()
    sourceTitle: string;
    /** English reference title at submission. */
    @IsString()
    @MaxLength(500)
    @Expose()
    referenceTitle: string;
    /** Original article settings, preserved after optional source deletion. */
    @IsDefined()
    @IsObject()
    @ValidateNested()
    @Type(() => RegroupArticleSettings)
    @Expose()
    source: RegroupArticleSettings;
    /** Destination settings reviewed before applying the move. */
    @IsDefined()
    @IsObject()
    @ValidateNested()
    @Type(() => RegroupArticleSettings)
    @Expose()
    destination: RegroupArticleSettings;
    /** Whether the moved translation will inherit different article-level images. */
    @IsBoolean()
    @Expose()
    sharedImageChanges: boolean;
    /** Whether the editor is asked to approve safe removal of an empty source. */
    @IsBoolean()
    @Expose()
    deleteEmptySource: boolean;
    /** Final source cleanup outcome; the translation move may succeed while the parent is retained. */
    @IsOptional()
    @IsIn(["deleted", "retained"])
    @Expose()
    cleanup?: "deleted" | "retained";
    /** Human-readable explanation of the cleanup outcome. */
    @IsOptional()
    @IsString()
    @Expose()
    cleanupReason?: string;
}

/** Server-created proposal; its suggested values stay immutable during review. */
export class EditorialProposalDto extends _baseDto {
    /** Missing on existing text-edit proposals; identifies the structural workflow. */
    @IsOptional()
    @IsIn(["regroup_translation"])
    @Expose()
    kind?: "regroup_translation";
    /** Immutable move plan and the eventual conditional cleanup outcome. */
    @ValidateIf((proposal, value) => proposal.kind === "regroup_translation" || value !== undefined)
    @IsDefined()
    @IsObject()
    @ValidateNested()
    @Type(() => RegroupingData)
    @Expose()
    regroup?: RegroupingData;
    /** Internal discriminator, excluded from ordinary reads and replication. */
    @Equals(DocType.EditorialProposal)
    @Expose()
    type: DocType.EditorialProposal;
    /** Identity provider that received the proposal. */
    @IsString()
    @IsNotEmpty()
    @Expose()
    providerId: string;
    /** Linked Luminary user who submitted the proposal. */
    @IsString()
    @IsNotEmpty()
    @Expose()
    createdBy: string;
    /** Server submission time in milliseconds since the Unix epoch. */
    @IsInt()
    @Min(0)
    @Expose()
    createdTimeUtc: number;
    /** Review lifecycle; applying may be retried after an interrupted request. */
    @IsIn(["pending", "applying", "applied", "rejected"])
    @Expose()
    status: "pending" | "applying" | "applied" | "rejected";
    /** Luminary editor who reviewed the proposal. */
    @IsOptional()
    @IsString()
    @Expose()
    reviewedBy?: string;
    /** Server review time in milliseconds since the Unix epoch. */
    @IsOptional()
    @IsInt()
    @Min(0)
    @Expose()
    reviewedTimeUtc?: number;
    /** Optional explanation of the review decision. */
    @IsOptional()
    @IsString()
    @MaxLength(2000)
    @Expose()
    reviewComment?: string;
    /** Existing Content document to which the proposed edits belong. */
    @IsString()
    @IsNotEmpty()
    @Expose()
    targetId: string;
    /** Article parent at submission, retained for access and conflict checks. */
    @IsString()
    @IsNotEmpty()
    @Expose()
    parentId: string;
    /** Translation language at submission. */
    @IsString()
    @IsNotEmpty()
    @Expose()
    language: string;
    /** Parent groups at submission, also required when reading old proposed text. */
    @ArrayNotEmpty()
    @IsArray()
    @IsString({ each: true })
    @IsNotEmpty({ each: true })
    @Expose()
    memberOf: string[];
    /** Language groups at submission, also required when reading old proposed text. */
    @ArrayNotEmpty()
    @IsArray()
    @IsString({ each: true })
    @IsNotEmpty({ each: true })
    @Expose()
    languageGroups: string[];
    /** Editable document version supplied by the submitting client. */
    @Matches(/^[a-f0-9]{16}$/)
    @Expose()
    baseVersion: string;
    /** Fingerprint of the target, parent, language scope and database revisions. */
    @Matches(/^[a-f0-9]{16}$/)
    @Expose()
    baseFingerprint: string;
    /** Full payload digest used to recognize an identical retry safely. */
    @Matches(/^[a-f0-9]{64}$/)
    @Expose()
    requestHash: string;
    /** Editor-supplied explanation, treated as untrusted document data. */
    @IsString()
    @IsNotEmpty()
    @MaxLength(2000)
    @Expose()
    reason: string;
    /** Before and after values for changed fields only. */
    @IsDefined()
    @IsObject()
    @ValidateNested()
    @Type(() => EditorialChangesDto)
    @Expose()
    changes: EditorialChangesDto;
    /** Names of the changed fields, available without loading article bodies. */
    @IsArray()
    @ArrayUnique()
    @ArrayMaxSize(7)
    @IsIn(EDITORIAL_FIELDS, { each: true })
    @Expose()
    changedFields: EditorialField[];
    /** Conservative changed-character estimate, not an approval decision. */
    @IsInt()
    @Min(0)
    @Expose()
    changedCharacters: number;
    /** Published content needs live-change review regardless of edit size. */
    @IsIn(["draft", "published"])
    @Expose()
    impact: "draft" | "published";
}
