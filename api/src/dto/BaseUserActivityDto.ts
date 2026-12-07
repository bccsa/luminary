import { Expose } from "class-transformer";
import {
    IsBoolean,
    IsEnum,
    IsInt,
    IsNotEmpty,
    IsOptional,
    IsString,
    IsUUID,
    Max,
    MaxLength,
    Min,
} from "class-validator";
import { UserActivityType } from "../enums";
import { _baseDocumentDto } from "./_baseDocumentDto";
import { MAX_ACTIVITY_ID_LENGTH, MAX_ACTIVITY_REFERENCE_LENGTH } from "./userActivity.constants";

export class BaseUserActivityDto extends _baseDocumentDto<UserActivityType> {
    /** Deterministic UUID identifying a post activity or a specific highlighted passage. */
    @IsUUID("5")
    @MaxLength(MAX_ACTIVITY_ID_LENGTH)
    @Expose()
    _id: string;

    /** Activity kind used to select the matching DTO. */
    @IsEnum(UserActivityType)
    @Expose()
    type: UserActivityType;

    /** Identifier of the post this activity belongs to. */
    @IsString()
    @IsNotEmpty()
    @MaxLength(MAX_ACTIVITY_REFERENCE_LENGTH)
    @Expose()
    parentId: string;

    /** Time of the user's action in UTC milliseconds, used to order conflicting changes. */
    @IsInt()
    @Min(0)
    @Max(Number.MAX_SAFE_INTEGER)
    @Expose()
    activityTimeUtc: number;

    /** Marks a removed activity so the removal can reach other devices. */
    @IsOptional()
    @IsBoolean()
    @Expose()
    deleted?: boolean;

    /** Server-assigned CouchDB revision; ignored on submitted changes. */
    @Expose()
    _rev?: string;

    /** Server-assigned update time in UTC milliseconds, used as the sync cursor. */
    @Expose()
    updatedTimeUtc?: number;
}
