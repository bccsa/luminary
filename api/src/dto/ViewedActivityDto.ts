import { Equals, IsEmpty } from "class-validator";
import { UserActivityType } from "../enums";
import { BaseUserActivityDto } from "./BaseUserActivityDto";

export class ViewedActivityDto extends BaseUserActivityDto {
    /** Identifies a viewed-post activity. */
    @Equals(UserActivityType.Viewed)
    type: UserActivityType.Viewed;

    /** Disallowed because viewing applies to a post rather than a translation. */
    @IsEmpty()
    contentId?: never;

    /** Disallowed because viewing does not identify a highlighted passage. */
    @IsEmpty()
    range?: never;
}
