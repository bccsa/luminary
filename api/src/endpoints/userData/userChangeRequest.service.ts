import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { instanceToPlain, plainToInstance } from "class-transformer";
import { maxLength, validate } from "class-validator";
import { UserActivityDto, USER_ACTIVITY_DTO_CLASSES } from "../../dto/UserActivityDto";
import type { BaseUserActivityDto } from "../../dto/BaseUserActivityDto";
import { ChangeReqAckDto } from "../../dto/ChangeReqAckDto";
import { AckStatus, UserActivityType } from "../../enums";
import { UserDataDbService } from "./userDataDb.service";
import { removeEmptyValues } from "../../util/removeEmptyValues";
import { isUserActivityType, userActivityDocumentId } from "./activityIdentity";
import type { ClassConstructor } from "class-transformer";
import {
    DEFAULT_USER_ACTIVITY_LIMITS,
    UserActivityLimits,
    UserDataConfig,
} from "../../configuration";

import { UserDataService } from "./userData.service";

@Injectable()
export class UserChangeRequestService {
    private readonly limits: UserActivityLimits;

    constructor(
        private readonly db: UserDataDbService,
        private readonly documents: UserDataService,
        config: ConfigService,
    ) {
        const settings = config.get<UserDataConfig>("userData");
        this.limits = {
            maxReferenceLength:
                settings?.maxReferenceLength ?? DEFAULT_USER_ACTIVITY_LIMITS.maxReferenceLength,
            maxHighlightTextLength:
                settings?.maxHighlightTextLength ??
                DEFAULT_USER_ACTIVITY_LIMITS.maxHighlightTextLength,
        };
    }

    async changeRequest(raw: unknown, owner: string): Promise<ChangeReqAckDto> {
        // An unavailable source must preserve the client's queue, including invalid queued docs.
        this.db.assertEnabled();
        const rejected = (message: string): ChangeReqAckDto => ({
            ack: AckStatus.Rejected,
            message,
        });
        if (!raw || typeof raw !== "object" || Array.isArray(raw))
            return rejected("Invalid user activity document");
        const type = (raw as { type?: unknown }).type;
        if (!isUserActivityType(type)) return rejected("Invalid user activity type");
        const dtoClass = USER_ACTIVITY_DTO_CLASSES[type] as ClassConstructor<BaseUserActivityDto>;
        const doc = plainToInstance(dtoClass, raw) as UserActivityDto;
        const errors = await validate(doc, { whitelist: true, forbidNonWhitelisted: false });
        if (errors.length) return rejected("Invalid user activity document");
        // Read configuration after Nest loads the environment, not while DTO
        // decorators execute at import time. Limits are cached per service instance.
        if (
            !maxLength(doc.parentId, this.limits.maxReferenceLength) ||
            (doc.type === UserActivityType.Highlighted &&
                (!maxLength(doc.contentId, this.limits.maxReferenceLength) ||
                    !maxLength(doc.range.text ?? "", this.limits.maxHighlightTextLength)))
        )
            return rejected("Invalid user activity document");
        if (doc.type === UserActivityType.Highlighted) {
            if (doc.range.end <= doc.range.start)
                return rejected("Invalid highlight passage offsets");
            if (!doc.deleted && (doc.range.color == null || doc.range.text == null))
                return rejected("A highlight requires a color and quoted text");
        }
        if (doc._id !== userActivityDocumentId(doc))
            return rejected("Invalid user activity identity");
        if (doc.type === UserActivityType.Highlighted && doc.deleted) {
            doc.range = { start: doc.range.start, end: doc.range.end };
        }
        doc.activityTimeUtc = Math.min(doc.activityTimeUtc, Date.now());
        const clean = instanceToPlain(doc, { excludeExtraneousValues: true }) as UserActivityDto;
        removeEmptyValues(clean);
        try {
            const result = await this.db.upsert(owner, clean);
            return result.stale
                ? {
                      ack: AckStatus.Rejected,
                      message: "A newer activity is already stored",
                      docs: [this.documents.toClient(owner, result.doc)],
                  }
                : { ack: AckStatus.Accepted };
        } catch {
            // Database failures are retryable; a rejected ack would discard the queued edit.
            throw new ServiceUnavailableException("Unable to store user activity; retry later");
        }
    }
}
