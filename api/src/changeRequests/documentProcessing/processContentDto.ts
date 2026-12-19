import { ContentDto } from "../../dto/ContentDto";
import { validateSlug } from "../validateSlug";
import { PostDto } from "../../dto/PostDto";
import { TagDto } from "../../dto/TagDto";
import { DbService } from "../../db/db.service";
import { DocType, PublishStatus, Uuid } from "../../enums";
import { computeFtsData } from "../../util/ftsIndexing";
import { sanitizeContentText } from "../../util/sanitizeContentText";
import { foldPreviousSlugs, isTrackableSlugChange } from "../computePreviousSlugs";
import { BadRequestException } from "@nestjs/common";
import { patchFreshDoc } from "./patchFreshDoc";

/**
 * Process Content DTO
 * @param doc
 * @param db
 * @param ignoredRedirectId
 * @param prevDoc - the document's previous revision, if any (used for previousSlugs tracking)
 */
export default async function processContentDto(
    doc: ContentDto,
    db: DbService,
    ignoredRedirectId?: Uuid,
    prevDoc?: ContentDto,
    updateSiblings = true,
): Promise<string[]> {
    // Server-controlled field; clients must not set it. Cleared here so any forged value
    // is dropped before persistence — only the unpublish path in DbService is allowed to set it.
    delete doc.statusChangeDeleteCmdId;
    delete doc.previousSlugs;

    // `text` is rendered with v-html in the app, so it must be safe before it is stored or indexed
    if (doc.text) doc.text = sanitizeContentText(doc.text);

    doc.slug = await validateSlug(doc.slug, doc._id, db);

    // Slug invariant: a published Content doc may not share a slug with a Redirect
    // (the redirect wins). Force the doc to draft + warn the editor. Done before the
    // availableTranslations computation below so the forced status is reflected there.
    const warnings: string[] = [];
    if (doc.status === PublishStatus.Published && !doc.deleteReq) {
        const redirectSlugFree = await db.checkUniqueSlug(
            doc.slug,
            ignoredRedirectId ?? doc._id,
            DocType.Redirect,
        );
        if (!redirectSlugFree) {
            doc.status = PublishStatus.Draft;
            warnings.push(
                `Cannot publish "${doc.slug}": a redirect already exists for this slug. The document was saved as a draft.`,
            );
        }
    }

    // Denormalized slug-rename history. Consumed by db.upsertDoc (deletes the old
    // slugs' static files on a permanent content delete) and by processChangeRequest
    // (emits a SlugChange DeleteCmd for the vacated slug on a redirect-less rename).
    if (prevDoc?.previousSlugs?.length) doc.previousSlugs = prevDoc.previousSlugs;
    if (isTrackableSlugChange(doc, prevDoc)) {
        doc.previousSlugs = foldPreviousSlugs(doc, prevDoc);
    }

    const parentQuery = await db.getDoc(doc.parentId);
    const parentDoc: PostDto | TagDto | undefined =
        parentQuery.docs.length > 0 ? parentQuery.docs[0] : undefined;

    // Copy essential properties from Post / Tag documents to Content documents
    if (parentDoc) {
        doc.memberOf = parentDoc.memberOf;
        doc.parentTags = parentDoc.tags;
        doc.parentImageData = parentDoc.imageData;
        doc.parentImageBucketId = parentDoc.imageBucketId;
        doc.parentMedia = parentDoc.media;
        doc.parentMediaBucketId = parentDoc.mediaBucketId;

        if (parentDoc.type == DocType.Post) {
            doc.parentPostType = (parentDoc as PostDto).postType;
        }

        if (parentDoc.type == DocType.Tag) {
            doc.parentTagType = (parentDoc as TagDto).tagType;
            doc.parentPinned = (parentDoc as TagDto).pinned;
            doc.parentTaggedDocs = (parentDoc as TagDto).taggedDocs;
        }
        doc.parentPublishDateVisible = parentDoc.publishDateVisible;
        doc.parentShowComingSoon = parentDoc.showComingSoon;

        if (parentDoc.alwaysOffline) doc.parentAlwaysOffline = true;
        else delete doc.parentAlwaysOffline;

        doc.parentUseVerticalTileLayout = parentDoc.useVerticalTileLayout;
        doc.parentAuthorType = parentDoc.authorType;

        if (parentDoc.linkDates) doc.parentLinkDates = true;
        else delete doc.parentLinkDates;
    }

    // Find all available translations, and add them to the content document's availableTranslations property
    const translationsQuery = await db.getContentByParentId(parentDoc._id);
    const translations = translationsQuery.docs.filter((d) => d._id !== doc._id);
    // Ignore submitted aliases. Only stored history, including siblings' history,
    // may supply article identities; a reviewed regrouping appends its old parent.
    const previousParentIds = [
        ...new Set([
            ...(prevDoc?.previousParentIds ?? []),
            ...translations.flatMap((translation) => translation.previousParentIds ?? []),
        ]),
    ]
        .filter((id) => id !== doc.parentId)
        .sort();
    if (previousParentIds.length > 128)
        throw new BadRequestException(
            "This article has too much regrouping history; ask a maintainer to review it.",
        );
    if (previousParentIds.length) doc.previousParentIds = previousParentIds;
    else delete doc.previousParentIds;
    const uniqueLanguages = new Set<Uuid>(
        translations.filter((d) => d.status === PublishStatus.Published).map((d) => d.language),
    );

    // If this content doc is published, add its language to the list of available translations
    if (doc.status == PublishStatus.Published) uniqueLanguages.add(doc.language);

    // Remove the current document's language from the list of available translations if the document is being deleted
    if (doc.deleteReq) uniqueLanguages.delete(doc.language);

    const availableTranslations = Array.from(uniqueLanguages);
    doc.availableTranslations = availableTranslations;

    // Translate access to every sibling translation is enforced upfront by
    // validateChangeRequestAccess whenever the parent has 'linkDates' enabled, so by the time
    // we get here the cascade below is already authorised for all translations.
    const propagateDates = parentDoc.linkDates && !doc.deleteReq;

    // Update all translations with the new list of available translations
    for (const sibling of updateSiblings ? translations : []) {
        await patchFreshDoc<ContentDto>(db, sibling._id, (t) => {
            t.availableTranslations = availableTranslations;
            if (previousParentIds.length) t.previousParentIds = previousParentIds;
            else delete t.previousParentIds;

            // Propagate this translation's date onto its siblings when the parent has linking
            // enabled. Guarded on "!== undefined" rather than blindly assigning: a Content doc
            // commonly has no publishDate (Draft, never scheduled) or no expiryDate (never set),
            // and that's not the same as a deliberate "clear this date" action — propagating
            // undefined would wipe a sibling's real date every time an unrelated translation is
            // saved without one.
            if (propagateDates) {
                if (doc.publishDate !== undefined) t.publishDate = doc.publishDate;
                if (doc.expiryDate !== undefined) t.expiryDate = doc.expiryDate;
            }
        });
    }

    // Compute pre-calculated FTS index data for the content document
    const ftsData = computeFtsData(doc);
    if (ftsData) {
        doc.fts = ftsData.fts;
        doc.ftsTokenCount = ftsData.ftsTokenCount;
    }

    doc.wordCount = ftsData.wordCount;

    return warnings;
}
