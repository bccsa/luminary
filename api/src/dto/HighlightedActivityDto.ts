import { Expose, Type } from "class-transformer";
import { Equals, IsNotEmpty, IsObject, IsString, ValidateNested } from "class-validator";
import { UserActivityType } from "../enums";
import { BaseUserActivityDto } from "./BaseUserActivityDto";
import { UserActivityRangeDto } from "./UserActivityRangeDto";

export class HighlightedActivityDto extends BaseUserActivityDto {
    /** Identifies a highlighted passage. */
    @Equals(UserActivityType.Highlighted)
    type: UserActivityType.Highlighted;

    /** Translation identifier; its configured length limit is checked by the user-change service. */
    @IsString()
    @IsNotEmpty()
    @Expose()
    contentId: string;

    /** Passage offsets, with color and quoted text omitted on removal tombstones. */
    @IsObject()
    @ValidateNested()
    @Type(() => UserActivityRangeDto)
    @Expose()
    range: UserActivityRangeDto;
}
