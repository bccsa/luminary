import { Equals, IsEmpty } from "class-validator";
import { UserActivityType } from "../enums";
import { BaseUserActivityDto } from "./BaseUserActivityDto";

export class LikedActivityDto extends BaseUserActivityDto {
    /** Identifies a liked-post activity. */
    @Equals(UserActivityType.Liked)
    type: UserActivityType.Liked;

    /** Disallowed because liking applies to a post rather than a translation. */
    @IsEmpty()
    contentId?: never;

    /** Disallowed because liking does not identify a highlighted passage. */
    @IsEmpty()
    range?: never;
}
