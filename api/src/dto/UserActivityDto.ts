import type { ClassConstructor } from "class-transformer";
import { UserActivityType } from "../enums";
import { ViewedActivityDto } from "./ViewedActivityDto";
import { LikedActivityDto } from "./LikedActivityDto";
import { HighlightedActivityDto } from "./HighlightedActivityDto";

export type UserActivityDto = ViewedActivityDto | LikedActivityDto | HighlightedActivityDto;

/** Enums identify activity kinds; their DTO constructors need an exhaustive lookup map. */
export const USER_ACTIVITY_DTO_CLASSES = {
    [UserActivityType.Viewed]: ViewedActivityDto,
    [UserActivityType.Liked]: LikedActivityDto,
    [UserActivityType.Highlighted]: HighlightedActivityDto,
} as const satisfies {
    [T in UserActivityType]: ClassConstructor<Extract<UserActivityDto, { type: T }>>;
};
