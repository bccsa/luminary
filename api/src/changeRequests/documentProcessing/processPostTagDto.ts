import { ContentDto } from "../../dto/ContentDto";
import { PostDto } from "../../dto/PostDto";
import { TagDto } from "../../dto/TagDto";
import { DbService } from "../../db/db.service";
import { DocType, SidecarType } from "../../enums";
import { ConflictException } from "@nestjs/common";
import { deleteImage, processImage } from "./processImageDto";
import { processMedia } from "./processMediaDto";
import { deleteMediaCollection } from "./deleteMediaCollection";
import { migrateMediaCollection } from "./migrateMediaCollection";
import { isInOurStorage } from "./mediaUrl";
import { patchFreshDoc } from "./patchFreshDoc";
import { StorageDto } from "../../dto/StorageDto";
import { assertHexKey } from "../../util/maskKey";
import {
    deleteSidecar,
    deleteSidecarsForParent,
    syncSidecarMemberOf,
} from "../../sidecar/sidecar.service";

/**
 * Work that must not run until the document has been written. Storage the document
 * still points at cannot be touched before the pointer moves.
 */
export type AfterCommitTask = () => Promise<string[]>;

/**
 * Process Post / Tag DTO
 * @param doc
 * @param prevDoc
 * @param db
 * @param afterCommit collects work for the caller to run once the document is written
 * @returns warnings from image processing
 */
export default async function processPostTagDto(
    doc: PostDto | TagDto,
    prevDoc: PostDto | TagDto | undefined,
    db: DbService,
    afterCommit: AfterCommitTask[] = [],
): Promise<string[]> {
    const warnings: string[] = [];

    // Cascade delete for Post and Tag documents to content documents
    if (doc.deleteReq) {
        const contentDocs = await db.getContentByParentId(doc._id);
        const approvalIds = [
            ...new Set(
                contentDocs.docs
                    .map((content) => (content as ContentDto).editorialApproval?.proposalId)
                    .filter(Boolean),
            ),
        ];
        if (approvalIds.length) {
            const approvals = await db.getDocs(approvalIds, [DocType.EditorialProposal]);
            if (approvals.docs.some((proposal: any) => proposal.status === "applying"))
                throw new ConflictException(
                    "Finish the pending article approval before deleting this article.",
                );
        }
        for (const contentDoc of contentDocs.docs) {
            contentDoc.deleteReq = true;
            await db.upsertDoc(contentDoc);
        }

        // Remove images from S3
        if (doc.imageData && prevDoc?.imageData) {
            const imageWarnings = await deleteImage(prevDoc.imageData, prevDoc.imageBucketId, db);
            warnings.push(...imageWarnings);
        }

        // Opt-in from the delete confirmation: irreversible, and the collection may be
        // referenced somewhere this API cannot see. prevDoc knows where the files are.
        // Read once and dropped, so the answer cannot outlive the request that gave it.
        const deleteFiles = doc.media?.deleteFiles;
        if (doc.media) delete doc.media.deleteFiles;

        if (deleteFiles) {
            warnings.push(
                ...(await deleteMediaCollection(prevDoc?.media, prevDoc?.mediaBucketId, db, {
                    ownerId: doc._id,
                })),
            );
        }

        // Sidecars go with their parent (hard delete, no DeleteCmd). Warn rather than
        // block the delete, as deleteImage does: an orphan is unreadable anyway.
        try {
            await deleteSidecarsForParent(db, doc._id);
        } catch (error) {
            warnings.push(`Failed to delete sidecars for ${doc._id}: ${error.message}`);
        }

        return warnings; // no need to process further
    }

    // Checked before any storage work, so a malformed key fails before uploads or copies.
    if (doc.media?.hlsKey) assertHexKey(doc.media.hlsKey);

    // Process image uploads
    if (doc.imageData) {
        let imageWarnings: string[] = [];

        if (!doc.imageBucketId) {
            imageWarnings.push("Bucket is not specified for image processing.");
        }

        // prevDoc is undefined on first upsert. A duplication request must include
        // existing file references and a source bucket on the parent document.
        if (!prevDoc && doc.imageData.duplicate) {
            const hasSourceFiles = doc.imageData.fileCollections?.some(
                (collection) => collection.imageFiles?.length > 0,
            );
            if (!doc.imageBucketId || !hasSourceFiles) {
                imageWarnings.push("Image duplication request is invalid.");
                delete doc.imageData.duplicate;
                doc.imageData.fileCollections = [];
            }
        }

        // Use the new bucket processing with db service for bucket lookup
        try {
            const result = await processImage(
                doc.imageData,
                prevDoc?.imageData,
                db,
                doc.imageBucketId,
                prevDoc?.imageBucketId, // Pass previous bucket ID for migration
            );
            imageWarnings = result.warnings;
            if (result.removeSource) afterCommit.push(result.removeSource);

            // If migration failed, revert to the old bucket ID to keep files accessible
            if (result.migrationFailed && prevDoc?.imageBucketId) {
                doc.imageBucketId = prevDoc.imageBucketId;
                warnings.push(
                    "Image migration failed. Reverted to previous bucket configuration to ensure files remain accessible.",
                );
            }
        } catch (error) {
            // If processing throws an error, also revert bucket ID
            if (prevDoc?.imageBucketId && doc.imageBucketId !== prevDoc.imageBucketId) {
                doc.imageBucketId = prevDoc.imageBucketId;
            }
            imageWarnings.push(`Bucket image processing failed: ${error.message}`);
        }

        if (imageWarnings && imageWarnings.length > 0) {
            warnings.push(...imageWarnings);
        }
        delete (doc as any).image; // Remove the legacy image field
    }

    let collectionMoved = false;

    if (doc.media) {
        // A collection in our own storage must name its bucket: that is how the URL is
        // stored relative, migrated and deleted. External media has no bucket to name.
        if (doc.media.hlsUrl && !doc.mediaBucketId) {
            const buckets = await db.getDocsByType(DocType.Storage);
            const publicUrls = buckets.docs.map((b: StorageDto) => b.publicUrl);

            if (isInOurStorage(doc.media.hlsUrl, publicUrls)) {
                throw new Error("Bucket is not specified for media processing.");
            }
        }

        // A bucket change takes the files with it: `mediaBucketId` and `hlsUrl` must
        // name the same bucket, or a later delete cannot find the collection. A document
        // that names no bucket has nowhere to move to, so it is not a bucket change.
        if (
            prevDoc?.mediaBucketId &&
            doc.mediaBucketId &&
            prevDoc.mediaBucketId !== doc.mediaBucketId
        ) {
            const migration = await migrateMediaCollection(
                doc.media,
                prevDoc.media?.hlsUrl,
                prevDoc.mediaBucketId,
                doc.mediaBucketId,
                db,
            );
            warnings.push(...migration.warnings);

            if (migration.failed) {
                doc.mediaBucketId = prevDoc.mediaBucketId;
                warnings.push(
                    "Media migration failed. Reverted to previous bucket configuration to ensure files remain accessible.",
                );
            } else if (migration.removeSource) {
                collectionMoved = true;
                afterCommit.push(migration.removeSource);
            }
        }

        // Deliberately not caught: the plaintext key exists only for this request, so a
        // saved `hlsUrl` without its `hlsKey_id` would be unrecoverable. Failing the
        // change request leaves the editor holding the key to retry.
        warnings.push(...(await processMedia(doc.media, doc, db)));
    }

    // Outside `if (doc.media)`: removing the whole media object removes the key too.
    // A fresh `hlsKey` in the same request is a replacement processMedia has already
    // stored at the same sidecar id (ADR 0019).
    if (prevDoc?.media?.hlsKey_id && !doc.media?.hlsKey_id && !doc.media?.hlsKey) {
        await deleteSidecar(db, doc._id, SidecarType.HlsEncryptionKey);
    }

    // A replaced or cleared URL may leave its collection unused, so the files go once the
    // document no longer points at them. A bucket move already cleans up after itself, and
    // a document without a bucket holds no files of ours.
    const prevMedia = prevDoc?.media;
    const prevBucketId = prevDoc?.mediaBucketId;
    if (
        prevMedia?.hlsUrl &&
        prevBucketId &&
        !collectionMoved &&
        prevMedia.hlsUrl !== doc.media?.hlsUrl
    ) {
        const replacedBy = doc.mediaBucketId === prevBucketId ? doc.media?.hlsUrl : undefined;
        afterCommit.push(() =>
            deleteMediaCollection(prevMedia, prevBucketId, db, { ownerId: doc._id, replacedBy }),
        );
    }

    // taggedDocs is server-owned: the client's copy dates from when the editor loaded the
    // tag, so saving it would drop everything tagged since (#2366).
    if (doc.type == DocType.Tag) {
        (doc as TagDto).taggedDocs = (await db.getTaggedDocIds(doc._id)).get(doc._id);
    }

    // Get content documents that are children of the Post / Tag document
    // and copy essential properties from the Post / Tag document to the child content document
    const contentDocs = await db.getContentByParentId(doc._id);
    for (const child of contentDocs.docs) {
        await patchFreshDoc<ContentDto>(db, child._id, (contentDoc) => {
            contentDoc.memberOf = doc.memberOf;
            contentDoc.parentTags = doc.tags;
            contentDoc.parentImageData = doc.imageData;
            contentDoc.parentImageBucketId = doc.imageBucketId;
            contentDoc.parentMedia = doc.media;
            contentDoc.parentMediaBucketId = doc.mediaBucketId;

            if (doc.type == DocType.Post) {
                contentDoc.parentPostType = (doc as PostDto).postType;
            }

            if (doc.type == DocType.Tag) {
                contentDoc.parentTagType = (doc as TagDto).tagType;
                contentDoc.parentPinned = (doc as TagDto).pinned;
                contentDoc.parentTaggedDocs = (doc as TagDto).taggedDocs;
            }

            contentDoc.parentPublishDateVisible = doc.publishDateVisible;
            contentDoc.parentShowComingSoon = doc.showComingSoon ?? false;

            if (doc.alwaysOffline) contentDoc.parentAlwaysOffline = true;
            else delete contentDoc.parentAlwaysOffline;
            contentDoc.parentUseVerticalTileLayout = doc.useVerticalTileLayout ?? false;
            contentDoc.parentAuthorType = doc.authorType;

            if (doc.linkDates) contentDoc.parentLinkDates = true;
            else delete contentDoc.parentLinkDates;
        });
    }

    // Re-stamp the parent's memberOf onto its sidecars (same groups as the parent);
    // run on every save, not just media changes.
    await syncSidecarMemberOf(db, doc);

    // tag caching to the taggedDocs / parentTaggedDocs property of tag / content documents. This is done to improve client query performance.
    const addedTags = prevDoc ? doc.tags.filter((tag) => !prevDoc.tags.includes(tag)) : doc.tags;
    const removedTags = prevDoc ? prevDoc.tags.filter((tag) => !doc.tags.includes(tag)) : [];
    const changedTags = addedTags
        .concat(removedTags)
        .filter((tag, index, self) => self.indexOf(tag) === index);
    if (!changedTags.length) return warnings;

    // Rebuilt from the stored docs' tags rather than patched in place, so a concurrent save
    // cannot lose an entry for good. This doc is written after processing, so the stored
    // copy still has its previous tags.
    const taggedByTag = await db.getTaggedDocIds(changedTags);
    for (const [tagId, ids] of taggedByTag) {
        const others = ids.filter((id) => id !== doc._id);
        taggedByTag.set(tagId, doc.tags.includes(tagId) ? [...others, doc._id] : others);
    }

    const tagDocs = (await db.getDocs(changedTags, [DocType.Tag])).docs as TagDto[];
    for (const tag of tagDocs) {
        tag.taggedDocs = taggedByTag.get(tag._id);
        await db.upsertDoc(tag);
    }

    const tagDocsContent = (await db.getContentByParentId(changedTags)).docs as ContentDto[];
    for (const content of tagDocsContent) {
        await patchFreshDoc<ContentDto>(db, content._id, (c) => {
            c.parentTaggedDocs = taggedByTag.get(c.parentId);
        });
    }

    return warnings;
}
