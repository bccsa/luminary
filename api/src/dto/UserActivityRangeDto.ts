import { Expose } from "class-transformer";
import { IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from "class-validator";
import { UserActivityColor } from "../enums";
import { MAX_HIGHLIGHT_TEXT_LENGTH } from "./userActivity.constants";

export class UserActivityRangeDto {
    /** Zero-based character offset at the start of the passage. */
    @IsInt()
    @Min(0)
    @Max(Number.MAX_SAFE_INTEGER)
    @Expose()
    start: number;

    /** Exclusive character offset at the end of the passage. */
    @IsInt()
    @Min(1)
    @Max(Number.MAX_SAFE_INTEGER)
    @Expose()
    end: number;

    /** Saved highlight color; omitted on removal tombstones. */
    @IsOptional()
    @IsEnum(UserActivityColor)
    @Expose()
    color?: UserActivityColor;

    /** Quoted passage used to relocate a highlight after edits; omitted on removal. */
    @IsOptional()
    @IsString()
    @MaxLength(MAX_HIGHLIGHT_TEXT_LENGTH)
    @Expose()
    text?: string;
}
