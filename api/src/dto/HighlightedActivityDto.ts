import { Expose, Type } from "class-transformer";
import { Equals, IsNotEmpty, IsObject, IsString, MaxLength, ValidateNested } from "class-validator";
import { UserActivityType } from "../enums";
import { BaseUserActivityDto } from "./BaseUserActivityDto";
import { UserActivityRangeDto } from "./UserActivityRangeDto";
import { MAX_ACTIVITY_REFERENCE_LENGTH } from "./userActivity.constants";

export class HighlightedActivityDto extends BaseUserActivityDto {
    /** Identifies a highlighted passage. */
    @Equals(UserActivityType.Highlighted)
    type: UserActivityType.Highlighted;

    /** Identifier of the content translation containing the highlighted passage. */
    @IsString()
    @IsNotEmpty()
    @MaxLength(MAX_ACTIVITY_REFERENCE_LENGTH)
    @Expose()
    contentId: string;

    /** Passage offsets, with color and quoted text omitted on removal tombstones. */
    @IsObject()
    @ValidateNested()
    @Type(() => UserActivityRangeDto)
    @Expose()
    range: UserActivityRangeDto;
}
