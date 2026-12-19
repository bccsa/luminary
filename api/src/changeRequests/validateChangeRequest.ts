import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { ChangeReqDto } from "../dto/ChangeReqDto";
import { ContentDto } from "../dto/ContentDto";
import { GroupDto } from "../dto/GroupDto";
import { LanguageDto } from "../dto/LanguageDto";
import { PostDto } from "../dto/PostDto";
import { TagDto } from "../dto/TagDto";
import { UserDto } from "../dto/UserDto";
import { DocType, PublishStatus, Uuid } from "../enums";
import { ValidationResult } from "./ValidationResult";
import { DbService } from "../db/db.service";
import { validateChangeRequestAccess } from "./validateChangeRequestAccess";
import { validateAcl } from "./aclValidation";
import { RedirectDto } from "../dto/RedirectDto";
import { StorageDto } from "../dto/StorageDto";
import { AuthProviderDto } from "../dto/AuthProviderDto";
import { AutoGroupMappingsDto } from "../dto/AutoGroupMappingsDto";
import { DefaultAffinityDto } from "../dto/DefaultAffinityDto";
import { mcpProviderConfigError } from "../mcp/mcpProviderConfig";
/**
 * DocType to DTO map
 */
const DocTypeMap = {
    content: ContentDto,
    group: GroupDto,
    language: LanguageDto,
    redirect: RedirectDto,
    post: PostDto,
    tag: TagDto,
    user: UserDto,
    storage: StorageDto,
    authProvider: AuthProviderDto,
    autoGroupMappings: AutoGroupMappingsDto,
    defaultAffinity: DefaultAffinityDto,
};

/**
 * Validates a change request received from a CMS / client
 * @param data
 * @param groupMembership
 * @param dbService
 */
export async function validateChangeRequest(
    data: any,
    groupMembership: Array<Uuid>,
    dbService: DbService,
    options: { allowParentChange?: boolean } = {},
): Promise<ValidationResult> {
    const changeRequest = plainToInstance(ChangeReqDto, data, {
        enableImplicitConversion: true,
    });

    // Validate main change request document
    let message = "Change request validation failed for the following constraints:\n";
    let validationResult = await dtoValidate(changeRequest, message);

    if (!validationResult.validated) {
        return validationResult;
    }

    // Check included document existence and type validity
    if (!changeRequest.doc.type || !Object.values(DocType).includes(changeRequest.doc.type)) {
        return {
            validated: false,
            error: `Submitted "${changeRequest.doc.type}" document validation failed:\nInvalid document type`,
        };
    }

    // Sidecars are server-side only; deny explicitly. DocType.Sidecar is a valid
    // enum member so the type check above won't reject it, and class-validator's
    // forbidUnknownValues could flip silently on a dependency bump.
    if (changeRequest.doc.type === DocType.Sidecar) {
        return {
            validated: false,
            error: `Submitted "${changeRequest.doc.type}" document validation failed:\nInvalid document type`,
        };
    }

    // Sidecar _ids are deterministic (sidecar-<parentId>-<sidecarType>, sidecar.service.ts)
    // and otherwise client-chosen on create. Without this guard a non-Sidecar doc could squat
    // a victim's future sidecar id, permanently breaking that write with an opaque
    // "Document type change not allowed" error pointing nowhere near the cause.
    if (typeof changeRequest.doc._id === "string" && changeRequest.doc._id.startsWith("sidecar-")) {
        return {
            validated: false,
            error: `Submitted "${changeRequest.doc.type}" document validation failed:\nDocument id may not use the reserved "sidecar-" prefix`,
        };
    }

    if (changeRequest.doc.type == DocType.Redirect) {
        const currentDoc = changeRequest.doc as RedirectDto;
        const slugIsUnique = await dbService.checkUniqueSlug(
            currentDoc.slug,
            currentDoc._id,
            DocType.Redirect,
        );
        if (!slugIsUnique) {
            return {
                validated: false,
                error: `Submitted "${changeRequest.doc.type}" document validation failed:\nSlug already has a redirect`,
            };
        }

        // Slug invariant: a Redirect may not be created over currently-published
        // Content (the redirect wins, but we reject rather than silently unpublish —
        // the editor must unpublish the content first). Draft content is fine.
        if (!currentDoc.deleteReq) {
            const colliding = await dbService.getDocsBySlug(currentDoc.slug, DocType.Content);
            if (colliding.some((c) => (c as ContentDto).status === PublishStatus.Published)) {
                return {
                    validated: false,
                    error: `Submitted "${changeRequest.doc.type}" document validation failed:\nPublished content already exists for slug "${currentDoc.slug}". Unpublish it before creating a redirect.`,
                };
            }
        }
    }

    // Validate and compact ACL's in Group Documents before DTO validation
    // so that stale DocType values are stripped before @IsEnum checks run.
    if (changeRequest.doc.type === DocType.Group) {
        const groupDoc = changeRequest.doc as GroupDto;
        groupDoc.acl = validateAcl(groupDoc.acl);
    }

    // Check included document validity
    const doc = plainToInstance(DocTypeMap[changeRequest.doc.type], changeRequest.doc, {
        enableImplicitConversion: true,
    });
    message = `Submitted ${changeRequest.doc.type} document validation failed for the following constraints:\n`;
    validationResult = await dtoValidate(doc, message);

    if (!validationResult.validated) {
        return validationResult;
    }

    if (changeRequest.doc.type === DocType.AuthProvider) {
        const mcpError = mcpProviderConfigError(doc as unknown as AuthProviderDto);
        if (mcpError) {
            return {
                validated: false,
                error: `Submitted "${changeRequest.doc.type}" document validation failed:\n${mcpError}`,
            };
        }
    }

    // Replace the included document in the change request with the validated document
    changeRequest.doc = doc;

    // Validate access
    const accessValidationResult = await validateChangeRequestAccess(
        changeRequest,
        groupMembership,
        dbService,
        options,
    );
    if (!accessValidationResult.validated) {
        return accessValidationResult;
    }

    return {
        validated: true,
        validatedData: changeRequest.doc,
    };
}

async function dtoValidate(data: any, message: string): Promise<ValidationResult> {
    // Try-catch is needed to handle nested validation errors (specifically for arrays?) which throws an exception instead of giving a meaningful validation result.
    // TODO: Might be possible to work around the exception according to https://dev.to/avantar/validating-nested-objects-with-class-validator-in-nestjs-1gn8 (see comments) - but seems like they are just handling the error in any case.
    try {
        const changeReqValidation = await validate(data, {
            whitelist: true,
        });
        if (changeReqValidation.length > 0) {
            changeReqValidation.forEach((c) => {
                if (c.constraints) {
                    message += Object.values(c.constraints).join("\n") + "\n";
                } else {
                    message += c.toString() + "\n";
                }
            });
            return {
                validated: false,
                error: message,
            };
        }
    } catch (err) {
        message += err.message;
        return {
            validated: false,
            error: message,
        };
    }

    return {
        validated: true,
    };
}
