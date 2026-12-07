import { Expose } from "class-transformer";
import { IsEnum, IsInt, IsOptional, IsString, Max, Min } from "class-validator";
import { UserActivityColor } from "../enums";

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

    /** Quoted passage for relocation; optional on removal, with a configured length limit. */
    @IsOptional()
    @IsString()
    @Expose()
    text?: string;
}
