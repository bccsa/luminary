import { UserActivityType } from "../enums";
import { ViewedActivityDto } from "./ViewedActivityDto";
import { LikedActivityDto } from "./LikedActivityDto";
import { HighlightedActivityDto } from "./HighlightedActivityDto";

export type UserActivityDto = ViewedActivityDto | LikedActivityDto | HighlightedActivityDto;

export const USER_ACTIVITY_DTO_CLASSES = {
    [UserActivityType.Viewed]: ViewedActivityDto,
    [UserActivityType.Liked]: LikedActivityDto,
    [UserActivityType.Highlighted]: HighlightedActivityDto,
} as const;
