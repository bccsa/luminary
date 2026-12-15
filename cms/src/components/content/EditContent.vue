<script setup lang="ts">
import BasePage from "@/components/BasePage.vue";
import LDialog from "@/components/common/LDialog.vue";
import EditContentParent from "@/components/content/EditContentParent.vue";
import LanguageSelector from "@/components/content/LanguageSelector.vue";
import { useNotificationStore } from "@/stores/notification";
import {
    db,
    AclPermission,
    PublishStatus,
    DocType,
    TagType,
    type ContentDto,
    type LanguageDto,
    type MediaDto,
    type TagDto,
    type Uuid,
    verifyAccess,
    PostType,
    isBucketRelative,
    toAbsoluteMediaUrl,
    useSharedHybridQuery,
    type GroupDto,
} from "luminary-shared";
import { storageSelection } from "@/composables/storageSelection";
import { groupsMissingDependencyAccess } from "@/components/groups/groupAccess";
import MissingAccessBanner from "@/components/groups/MissingAccessBanner.vue";
import { useEditContentSource } from "./composables/useEditContentSource";
import { useContentLanguage } from "./composables/useContentLanguage";
import { useContentPermissions } from "./composables/useContentPermissions";
import { buildContentDuplicate } from "./util/buildContentDuplicate";
import { DocumentIcon, TagIcon } from "@heroicons/vue/24/solid";
import { computed, ref, watch } from "vue";
import EditContentText from "@/components/content/EditContentText.vue";
import EditContentBasic from "@/components/content/EditContentBasic.vue";
import EditContentParentValidation from "@/components/content/EditContentParentValidation.vue";
import EmptyState from "@/components/EmptyState.vue";
import LoadingBar from "@/components/LoadingBar.vue";
import ConfirmBeforeLeavingModal from "@/components/modals/ConfirmBeforeLeavingModal.vue";
import router from "@/router";
import { capitaliseFirstLetter } from "@/util/string";
import {
    ArrowTopRightOnSquareIcon,
    PlusIcon,
    ChevronDownIcon,
    CheckCircleIcon,
} from "@heroicons/vue/20/solid";
import { DocumentDuplicateIcon } from "@heroicons/vue/24/outline";
import { clientAppUrl, cmsLanguages } from "@/globalConfig";
import EditContentImage from "./EditContentImage.vue";
import EditContentMedia from "./EditContentMedia.vue";
import IncomingChangesModal from "./IncomingChangesModal.vue";
import { ArrowPathIcon, ExclamationTriangleIcon } from "@heroicons/vue/20/solid";
import LCard from "@/components/common/LCard.vue";
import EditContentActionsWrapper from "./EditContentActionsWrapper.vue";
import { TrashIcon } from "@heroicons/vue/24/outline";
import LButton from "@/components/button/LButton.vue";
import LDropdown from "../common/LDropdown.vue";

type Props = {
    id: Uuid;
    languageCode?: string;
    docType: DocType.Post | DocType.Tag;
    tagOrPostType: TagType | PostType;
    onOpenMobileSidebar?: () => void;
};
const props = defineProps<Props>();

const { addNotification } = useNotificationStore();

// Data layer — local-first loading, editable copies + dirty tracking, and the
// save / revert / duplicate primitives — lives in the composable. UI orchestration
// (permissions, notifications, routing, language selection) stays here.
const source = useEditContentSource({
    id: () => props.id,
    docType: props.docType,
    tagOrPostType: props.tagOrPostType,
    onParentNotFound: () => {
        addNotification({
            title: "Parent not found",
            description: "The parent document was not found in the database",
            state: "error",
            timer: 5000,
        });
        router.push({
            name: "overview",
            params: { docType: props.docType, tagOrPostType: props.tagOrPostType },
        });
    },
});
const {
    newDocument,
    editableParent,
    editableContent,
    existingParent,
    existingContent,
    isDirty,
    isParentDirty,
    isContentItemDirty,
    hasLocalChanges,
    hasIncomingChanges,
    isIncomingChange,
    isLoading,
} = source;

const showDeleteModal = ref(false);
/**
 * Whether the delete should take the media files in storage with it.
 *
 * Off by default and reset whenever the dialog opens: an irreversible option that
 * remembers a previous "yes" is one someone eventually triggers without meaning to.
 */
const deleteMediaFiles = ref(false);
watch(showDeleteModal, (open) => {
    if (open) deleteMediaFiles.value = false;
});

const { getBucketById } = storageSelection();
const showReplaceMediaModal = ref(false);
/** The save takes the video off rather than putting another in its place. */
const deletesMedia = computed(() => !editableParent.value?.media?.hlsUrl);

/**
 * True when saving drops a saved video in one of our buckets. The API then deletes its
 * files from storage, so the editor confirms before the save goes through.
 */
const replacesStoredMedia = computed(() => {
    const saved = existingParent.value;
    const savedUrl = saved?.media?.hlsUrl;
    if (!savedUrl || !saved?.mediaBucketId) return false;
    if (savedUrl === editableParent.value?.media?.hlsUrl) return false;
    if (isBucketRelative(savedUrl)) return true;

    const bucketRoot = toAbsoluteMediaUrl("/", getBucketById(saved.mediaBucketId)?.publicUrl);
    return !!bucketRoot && savedUrl.startsWith(bucketRoot);
});

const allGroups = useSharedHybridQuery<GroupDto>(() => ({ selector: { type: DocType.Group } }), {
    live: true,
});

/**
 * Groups whose members can view this document but hold no Storage view on the group of a
 * bucket it uses, so they would see the document and never receive the bucket.
 */
const missingBucketAccess = (bucketId: string | undefined) => {
    const parent = editableParent.value;
    if (!parent || !bucketId) return [];
    const bucketGroups = getBucketById(bucketId)?.memberOf ?? [];
    return groupsMissingDependencyAccess(
        parent.memberOf,
        props.docType,
        bucketGroups,
        DocType.Storage,
        allGroups.value,
    );
};

const accessWarnings = computed(() => {
    const parent = editableParent.value;
    return [
        {
            key: "media",
            subject:
                "the storage bucket its video is stored in, so they will not be able to play the video",
            groups: parent?.media?.hlsUrl ? missingBucketAccess(parent.mediaBucketId) : [],
        },
        {
            key: "image",
            subject:
                "the storage bucket its images are stored in, so they will not be able to see the images",
            groups: parent?.imageData?.fileCollections?.length
                ? missingBucketAccess(parent.imageBucketId)
                : [],
        },
    ].filter((w) => w.groups.length);
});

// Concurrent-edit conflict UI: banner + read-only diff modal (ticket #932). Detection is driven by
// `hasIncomingChanges` (toEditable `isModified` under the hood); "Use server version" reloads so the
// composable's load() re-reads the fresh doc already in Dexie, discarding the user's unsaved edits.
const showIncomingModal = ref(false);
const acceptServerVersion = () => window.location.reload();

const icon = props.docType === DocType.Tag ? TagIcon : DocumentIcon;

const notify = (state: "success" | "error" | "info", title: string, description: string) =>
    addNotification({ title, description, state });

// Which translation is being edited (driven by the route), + the language lists.
const {
    selectedLanguageId,
    selectedLanguage,
    selectedContent,
    selectedContentExisting,
    untranslatedLanguages,
} = useContentLanguage({
    languageCode: () => props.languageCode,
    editableContent,
    existingContent,
});

// ACL-derived capability flags for the current parent + selected language.
const { canTranslate, canPublish, canEditParent, canDelete } = useContentPermissions({
    editableParent,
    docType: props.docType,
    selectedLanguage,
    selectedContent,
});

// A content doc's `availableTranslations` field lists every language this post/tag has a
// translation in, computed server-side without regard to the acting user's access. The CMS
// only syncs (and therefore only shows here in `editableContent`) translations the user has
// access to — so if `availableTranslations` names a language we have no local content doc
// for, there's a sibling translation this user can't see. That's the CMS-side reflection of
// the all-or-nothing "Translate access to every translation" gate the API enforces on the
// linkDates date cascade (see api/src/changeRequests/validateChangeRequestAccess.ts) —
// EditContentParent's own toggle-disabling check can't catch this case because it only ever
// reasons about the translations it can see.
const hasAccessToAllTranslations = computed(() => {
    const visibleLanguageIds = new Set(editableContent.value.map((c) => c.language));
    const availableTranslationIds = editableContent.value.flatMap(
        (c) => c.availableTranslations ?? [],
    );
    return availableTranslationIds.every((id) => visibleLanguageIds.has(id));
});

const createTranslation = (language: LanguageDto) => {
    const newContent: ContentDto = {
        _id: db.uuid(),
        type: DocType.Content,
        updatedTimeUtc: Date.now(),
        memberOf: [],
        parentId: editableParent.value?._id as Uuid,
        parentType: editableParent.value?.docType as DocType.Post | DocType.Tag,
        language: language._id,
        status: PublishStatus.Draft,
        title: `Translation for ${language.name}`,
        slug: "",
        parentTags: [],
    };
    editableContent.value.push(newContent);
    // Navigate to the new translation — the route's languageCode drives selection.
    router.replace({
        name: "edit",
        params: {
            docType: editableParent.value?.docType,
            tagType:
                editableParent.value?.docType === DocType.Tag
                    ? (editableParent.value as unknown as TagDto).tagType
                    : undefined,
            id: editableParent.value?._id,
            languageCode: language.languageCode,
        },
    });
};

// Valid only when both the parent (group membership) and the translations are. Saving gates the
// encode too, so a post with no group can never be saved, or encoded, into a document nobody can read.
const parentIsValid = ref(true);
const translationsAreValid = ref(true);
const isValid = computed(() => parentIsValid.value && translationsAreValid.value);

// Guards against a rapid second save re-entering while the first is still queuing changes.
const isSaving = ref(false);

/** `mediaConfirmed`: the editor has already agreed to the video's files going, where they deleted it. */
const saveChanges = async (options?: {
    mediaConfirmed?: boolean;
    notice?: { title: string; description: string };
}) => {
    if (isSaving.value) return;
    if (!isValid.value) {
        notify("error", "Changes not saved", "There are validation errors that prevent saving");
        return;
    }
    const prevContentDoc = existingContent.value?.find(
        (d) => d.language === selectedLanguageId.value,
    );
    const isPublished = prevContentDoc?.status === PublishStatus.Published;
    if (
        isPublished &&
        !verifyAccess(editableParent.value.memberOf, props.docType, AclPermission.Publish)
    ) {
        notify(
            "error",
            "Insufficient Permissions",
            "You cannot modify a published document without publish access.",
        );
        return;
    }
    if (!canTranslate.value) {
        notify(
            "error",
            "Insufficient Permissions",
            "You need translate access to save this content.",
        );
        return;
    }
    if (editableParent.value?.linkDates && !hasAccessToAllTranslations.value) {
        notify(
            "error",
            "Insufficient Permissions",
            "You need translate access to every translation of this content to save changes while dates are linked.",
        );
        return;
    }

    if (replacesStoredMedia.value && options?.mediaConfirmed !== true) {
        showReplaceMediaModal.value = true;
        return;
    }
    await persistChanges(options?.notice);
    return true;
};

/** `notice`: what the save did, when it says more than "saved". */
const persistChanges = async (notice?: { title: string; description: string }) => {
    isSaving.value = true;
    try {
        await source.save(selectedLanguage.value?._id);
        notify(
            "success",
            notice?.title ?? `${capitaliseFirstLetter(props.tagOrPostType)} saved`,
            notice?.description ?? `The ${props.tagOrPostType} was saved successfully`,
        );
    } finally {
        isSaving.value = false;
    }
};

// Other unsaved edits are the editor's to save, so they are never saved on their behalf.
// The encode writes the bucket it chose as well as the URL; both are its own.
const saveEncodedMedia = async (write: () => void) => {
    const hadOtherEdits = source.hasEditsBesides(["media", "mediaBucketId"]);
    write();
    if (hadOtherEdits) {
        notify(
            "info",
            "Save to show the video",
            `The app shows this ${props.tagOrPostType}'s video as coming soon once it is saved.`,
        );
        return;
    }
    await saveChanges();
};

// A new version of the saved video is the encoder's change, not the editor's, so it is
// saved on its own and the editor's other edits stay theirs to save.
const saveMediaOnly = async (media: Pick<MediaDto, "hlsUrl" | "hlsKey">) => {
    const otherEdits = source.hasEditsBesides(["media"]);
    try {
        await source.saveMedia(media);
    } catch (err: any) {
        notify(
            "error",
            "Video not saved",
            `The edited video could not be saved to this ${props.tagOrPostType}: ${err?.message ?? err}`,
        );
        return;
    }
    notify(
        "success",
        "Video saved",
        otherEdits
            ? `The edited video was saved to this ${props.tagOrPostType}. Your other changes are not saved yet.`
            : `The edited video was saved to this ${props.tagOrPostType}.`,
    );
};

// The delete saves at once, so other unsaved edits must be the editor's to save first.
const saveDeletedMedia = async (write: () => void) => {
    if (source.hasEditsBesides(["media"])) {
        notify(
            "info",
            "Save your other changes first",
            `Save or revert your other changes to this ${props.tagOrPostType}, then delete the video.`,
        );
        return;
    }
    write();
    // After the write: a saved video in our storage now leaves it.
    const filesGo = replacesStoredMedia.value;
    await saveChanges({
        mediaConfirmed: true,
        notice: filesGo
            ? {
                  title: "Video deleted",
                  description: `The video was removed from this ${props.tagOrPostType} and its files are being deleted from storage.`,
              }
            : {
                  title: "Video removed",
                  description: `The video was removed from this ${props.tagOrPostType}. Nothing was deleted where it is hosted.`,
              },
    });
};

const revertChanges = () => {
    if (!isDirty.value) {
        notify("error", "No changes", "There were no changes to revert");
        return;
    }
    source.revert();
    notify(
        "success",
        `${capitaliseFirstLetter(props.tagOrPostType)} reverted`,
        `The changes to the ${props.tagOrPostType} have been reverted`,
    );
};

const deleteParent = async (deleteMediaFiles = false) => {
    if (!editableParent.value) return;
    if (!canDelete.value) {
        notify("error", "Insufficient Permissions", "You do not have delete permission");
        return;
    }

    const deleted = await source.deleteParent(deleteMediaFiles);
    if (!deleted) {
        notify(
            "error",
            `Failed to delete ${props.tagOrPostType}`,
            `The ${props.tagOrPostType} could not be deleted`,
        );
        return;
    }

    notify(
        "success",
        `${capitaliseFirstLetter(props.tagOrPostType)} deleted`,
        `The ${props.tagOrPostType} was successfully deleted`,
    );
    router.push({
        name: "overview",
        params: { docType: props.docType, tagOrPostType: props.tagOrPostType },
    });
};

router.currentRoute.value.meta.title = `Edit ${props.tagOrPostType}`;

watch(selectedLanguage, () => {
    if (selectedLanguage.value && editableParent.value) {
        router.replace(
            `/${props.docType}/edit/${props.tagOrPostType}/${editableParent.value._id}/${selectedLanguage.value?.languageCode}`,
        );
    }
});

const liveUrl = computed(() => {
    if (!selectedContent.value) return "";
    const url = new URL(
        selectedContent.value.slug,
        clientAppUrl.value ? clientAppUrl.value : "http://localhost",
    );
    return url.toString();
});

const showDuplicateModal = ref(false);
const duplicateImageOnCopy = ref(true);
watch(showDuplicateModal, (open) => {
    if (open) duplicateImageOnCopy.value = true;
});

const duplicate = async () => {
    showDuplicateModal.value = false;
    if (!editableParent.value) return;
    const { parent: clonedParent, content: clonedContent } = buildContentDuplicate(
        editableParent.value,
        editableContent.value,
        { duplicateImage: duplicateImageOnCopy.value },
    );
    source.installClones(clonedParent, clonedContent);
    if (import.meta.env.MODE !== "test") {
        await router.replace({
            name: "edit",
            params: {
                docType: props.docType,
                tagType: props.docType === DocType.Tag ? props.tagOrPostType : undefined,
                id: clonedParent._id,
                languageCode: selectedLanguage.value?.languageCode,
                tagOrPostType: props.tagOrPostType,
            },
        });
    }
    notify(
        "success",
        "Successfully duplicated",
        `This ${props.tagOrPostType} has successfully been duplicated`,
    );
};

const showLanguageSelector = ref(false);

// Quick language switcher (app SingleContent-style) — switch the translation being
// edited from a compact dropdown. The existing translations' language docs, sorted.
const showQuickLang = ref(false);
const translationLanguages = computed(() =>
    editableContent.value
        .filter((c) => !c.deleteReq)
        .map((c) => cmsLanguages.value.find((l) => l._id === c.language))
        .filter((l): l is LanguageDto => !!l)
        .sort((a, b) => a.name.localeCompare(b.name)),
);
const switchLanguage = (lang: LanguageDto) => {
    showQuickLang.value = false;
    if (!editableParent.value) return;
    // Same navigation the translation badges use — the route's languageCode drives selection.
    router.replace({
        name: "edit",
        params: {
            docType: editableParent.value.docType,
            tagType:
                editableParent.value.docType === DocType.Tag
                    ? (editableParent.value as unknown as TagDto).tagType
                    : undefined,
            id: editableParent.value._id,
            languageCode: lang.languageCode,
        },
    });
};

const contentActions = computed(() => {
    const actions = [
        {
            name: "Preview",
            action: () => window.open(liveUrl.value, "_blank"),
            icon: ArrowTopRightOnSquareIcon,
            iconClass: "h-5 w-5 flex-shrink-0 dark:text-zinc-100 text-zinc-500",
        },
        {
            name: "Duplicate",
            action: () => (showDuplicateModal.value = true),
            icon: DocumentDuplicateIcon,
            iconClass: "h-5 w-5 flex-shrink-0 dark:text-zinc-100 text-zinc-500",
        },
    ];
    if (canDelete.value) {
        actions.push({
            name: "Delete",
            action: () => (showDeleteModal.value = true),
            icon: TrashIcon,
            iconClass: "h-5 w-5 text-red-500 dark:text-red-400 flex-shrink-0",
        });
    }
    return actions;
});

// Shared props for the mobile + desktop action bars (they differ only by `mobile`).
const actionsWrapperProps = computed(() => ({
    revert: revertChanges,
    save: saveChanges,
    delete: deleteParent,
    duplicate,
    parentId: editableParent.value?._id,
    liveUrl: liveUrl.value,
    isPublished: selectedContentExisting.value?.status === PublishStatus.Published,
    newDocument,
    isDirty: isDirty.value,
    isSaving: isSaving.value,
    isLocalChange: hasLocalChanges.value,
    actions: contentActions.value,
}));

import { useMediaQuery } from "@vueuse/core";

const isLgScreen = useMediaQuery("(min-width: 1024px)");
watch(isLgScreen, (isLg) => {
    if (isLg) showQuickLang.value = false;
});
</script>

<template>
    <div
        v-if="!newDocument && !editableParent?.updatedTimeUtc"
        class="relative flex items-center justify-center"
    >
        <div class="flex flex-col items-center gap-4">
            <div class="flex items-center gap-2 text-lg"><LoadingBar /></div>
        </div>
    </div>

    <BasePage
        :icon="icon"
        :loading="isLoading"
        :is-full-width="true"
        :backLinkParams="{
            docType: docType,
            tagOrPostType: tagOrPostType,
            parentId: editableParent._id,
            languageCode: languageCode,
        }"
        :onOpenMobileSidebar="onOpenMobileSidebar"
        :contentInset="false"
        v-if="editableParent"
        class="relative"
    >
        <template #pageNav>
            <h1 class="text-md font-semibold leading-7 dark:text-zinc-100 lg:hidden">
                {{ `Edit ${props.docType}` }}
            </h1>
            <h1 class="text-md hidden font-semibold leading-7 dark:text-zinc-100 lg:block">
                {{ selectedContent?.title }}
            </h1>
        </template>

        <template #languageSelector>
            <div
                v-if="selectedLanguage && translationLanguages.length > 1"
                class="flex px-1 lg:hidden"
            >
                <LDropdown
                    v-model:show="showQuickLang"
                    placement="bottom-start"
                    panel-class="!w-40"
                >
                    <template #trigger>
                        <button
                            type="button"
                            data-test="quick-language-switch"
                            class="flex items-center gap-1 rounded-md px-2 py-1 text-sm font-medium text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-slate-700"
                        >
                            {{ selectedLanguage.languageCode.toUpperCase() }}
                            <ChevronDownIcon class="h-4 w-4 text-zinc-500 dark:text-zinc-400" />
                        </button>
                    </template>
                    <div class="py-1">
                        <button
                            v-for="lang in translationLanguages"
                            :key="lang._id"
                            type="button"
                            role="menuitem"
                            data-test="quick-language-option"
                            class="flex w-full items-center justify-between gap-3 whitespace-nowrap px-4 py-2 text-left text-sm text-zinc-800 hover:bg-zinc-50 dark:bg-slate-800 dark:text-zinc-200 dark:hover:bg-slate-700"
                            @click="switchLanguage(lang)"
                        >
                            {{ lang.name }}
                            <CheckCircleIcon
                                v-if="lang._id === selectedLanguage._id"
                                class="h-5 w-5 flex-shrink-0 text-yellow-500 dark:text-yellow-400"
                            />
                        </button>
                    </div>
                </LDropdown>
            </div>
        </template>

        <template #topBarActionsMobile>
            <EditContentActionsWrapper v-bind="actionsWrapperProps" :mobile="true" />
        </template>
        <!-- desktop actions -->
        <template #topBarActionsDesktop>
            <EditContentActionsWrapper v-bind="actionsWrapperProps" :mobile="false" />
        </template>
        <!-- Concurrent-edit warning: someone else changed this doc on the server while we hold edits. -->
        <div
            v-if="hasIncomingChanges"
            data-test="incoming-changes-banner"
            class="mx-2 mb-2 mt-2 flex items-center gap-2 rounded-md border border-yellow-200 bg-yellow-50 px-3 py-2 text-sm text-yellow-800 dark:border-yellow-900 dark:bg-yellow-950/20 dark:text-yellow-400 lg:ml-10 lg:mr-8"
        >
            <ExclamationTriangleIcon
                class="h-5 w-5 flex-shrink-0 text-yellow-500 dark:text-yellow-400"
            />
            <span>This document was changed remotely by someone else.</span>
            <button
                type="button"
                class="ml-auto flex items-center gap-1 whitespace-nowrap font-medium text-yellow-900 underline hover:text-yellow-950 dark:text-yellow-300 dark:hover:text-yellow-200"
                data-test="incoming-changes-review"
                @click="showIncomingModal = true"
            >
                <ArrowPathIcon class="h-4 w-4" />
                Review changes
            </button>
        </div>
        <!-- Viewers of this document who are not allowed to read a bucket it depends on. -->
        <MissingAccessBanner
            v-for="warning in accessWarnings"
            :key="warning.key"
            :data-test="`${warning.key}-access-banner`"
            class="mx-2 mb-2 mt-2 lg:ml-10 lg:mr-8"
            :groups="warning.groups"
            :subject="warning.subject"
        />
        <div
            class="flex flex-col gap-0 lg:h-full lg:min-h-0 lg:flex-row lg:gap-2 lg:overflow-hidden lg:pl-8"
        >
            <!-- sidebar -->
            <div
                class="w-full flex-shrink-0 lg:h-full lg:min-h-0 lg:w-[336px]"
                v-if="editableParent"
            >
                <div
                    class="scrollbar-hide lg:h-full lg:min-h-0 lg:overflow-y-auto lg:px-2 lg:pb-2 lg:pt-2"
                >
                    <div class="flex flex-col gap-[8px] pb-0 lg:gap-2 lg:pb-4">
                        <EditContentParent
                            v-if="editableParent"
                            :docType="props.docType"
                            :tagOrPostType="props.tagOrPostType"
                            :language="selectedLanguage"
                            :isParentDirty="isParentDirty"
                            :disabled="!canEditParent"
                            :newDocument="newDocument"
                            :content="editableContent"
                            class="border-zinc-200 dark:border-slate-700"
                            v-model:parent="editableParent"
                            @updateIsValid="(val) => (parentIsValid = val)"
                        >
                            <template #supplementary>
                                <!-- Image, media + video live inside the settings card. -->
                                <div class="mt-4 border-t pt-3 dark:border-slate-700">
                                    <div class="flex flex-col gap-1">
                                        <EditContentImage
                                            v-if="editableParent"
                                            embedded
                                            :docType="props.docType"
                                            :tagOrPostType="props.tagOrPostType"
                                            :disabled="!canEditParent"
                                            :newDocument="newDocument"
                                            class="border-zinc-200 dark:border-slate-700"
                                            v-model:parent="editableParent"
                                        />

                                        <div
                                            class="border-t pt-3 dark:border-slate-700"
                                            role="separator"
                                            aria-hidden="true"
                                        />

                                        <EditContentMedia
                                            v-if="editableParent"
                                            :disabled="!canEditParent"
                                            :title="editableContent?.[0]?.title"
                                            :showVideo="Boolean(selectedContent)"
                                            :saveBeforeEncode="
                                                existingParent && !isDirty ? undefined : saveChanges
                                            "
                                            :saveEncodedMedia="saveEncodedMedia"
                                            :savedParent="existingParent"
                                            :saveMediaOnly="saveMediaOnly"
                                            :saveDeletedMedia="saveDeletedMedia"
                                            v-model:parent="editableParent"
                                        />
                                    </div>
                                </div>
                            </template>
                        </EditContentParent>

                        <!-- Translations + the per-translation fields, merged into a single
                             "Basic" card (each child renders `bare`). Video lives in the
                             settings card above. -->
                        <LCard title="Basic" class="bg-white dark:bg-slate-800">
                            <EditContentParentValidation
                                bare
                                :tag-or-post-type="props.tagOrPostType"
                                :can-translate="canTranslate"
                                :can-delete="canDelete"
                                :can-publish="canPublish"
                                :can-edit="canEditParent"
                                v-if="editableContent"
                                v-model:editableParent="editableParent"
                                v-model:editableContent="editableContent"
                                :languages="cmsLanguages"
                                :untranslatedLanguages="untranslatedLanguages"
                                :isContentItemDirty="isContentItemDirty"
                                class="border-zinc-200 dark:border-slate-700"
                                :existingContent="existingContent"
                                @updateIsValid="(val) => (translationsAreValid = val)"
                                @create-translation="(language) => createTranslation(language)"
                            />

                            <template v-if="selectedContent">
                                <div
                                    class="border-t pt-3 dark:border-slate-700"
                                    role="separator"
                                    aria-hidden="true"
                                />
                                <EditContentBasic
                                    bare
                                    v-model:content="selectedContent"
                                    :selectedLanguage="selectedLanguage!"
                                    :disabled="!canTranslate"
                                    :disable-publish="!canPublish"
                                />
                            </template>
                        </LCard>
                    </div>
                </div>
            </div>
            <!-- main content instance -->
            <div
                class="flex w-full min-w-0 flex-1 flex-col lg:h-full lg:min-h-0 lg:overflow-hidden"
            >
                <div
                    class="flex w-full flex-1 flex-col bg-white dark:border-slate-700 dark:bg-slate-800/30 lg:min-h-0 lg:overflow-hidden lg:border-l lg:border-zinc-200"
                >
                    <EmptyState
                        v-if="!selectedContent"
                        :icon="icon"
                        title="No translation"
                        description="Please select a language to start editing"
                        data-test="no-content"
                        class="mb-3 flex flex-col items-center justify-center lg:mb-0"
                    >
                        <div class="relative flex flex-col items-center lg:inline-block">
                            <LDropdown
                                v-model:show="showLanguageSelector"
                                placement="bottom-center"
                            >
                                <template #trigger>
                                    <LButton
                                        :icon="PlusIcon"
                                        class="h-max w-fit"
                                        variant="muted"
                                        data-test="add-translation-button"
                                        aria-label="Add translation"
                                    >
                                        <template #tooltip>Add a new translation</template>
                                    </LButton>
                                </template>
                                <div>
                                    <LanguageSelector
                                        data-test="language-selector"
                                        :parent="editableParent"
                                        :content="editableContent"
                                        :languages="untranslatedLanguages"
                                        v-model:show-selector="showLanguageSelector"
                                        @create-translation="createTranslation"
                                        placement="top-center"
                                    />
                                </div>
                            </LDropdown>
                        </div>
                    </EmptyState>
                    <EditContentText
                        v-else
                        v-model:content="selectedContent"
                        :selectedLanguage="selectedLanguage!"
                        :disabled="!canTranslate"
                        :disablePublish="!canPublish"
                        class="flex w-full flex-col lg:min-h-0 lg:flex-1"
                    />
                </div>
            </div>
        </div>
    </BasePage>

    <!-- modals -->
    <ConfirmBeforeLeavingModal :isDirty="isDirty && !editableParent?.deleteReq" />
    <IncomingChangesModal
        v-model:open="showIncomingModal"
        :existingParent="existingParent"
        :editableParent="editableParent"
        :existingContent="existingContent"
        :editableContent="editableContent"
        :isIncomingChange="isIncomingChange"
        @accept="acceptServerVersion"
        @dismiss="showIncomingModal = false"
    />
    <LDialog
        v-model:open="showDeleteModal"
        :title="`Delete ${props.tagOrPostType} and all translations`"
        :description="`Are you sure you want to delete this ${props.tagOrPostType} and all the translations? This action cannot be undone.`"
        :primaryAction="
            async () => {
                await deleteParent(deleteMediaFiles);
                showDeleteModal = false;
            }
        "
        :secondaryAction="() => (showDeleteModal = false)"
        primaryButtonText="Delete"
        secondaryButtonText="Cancel"
        context="danger"
        :showClosingButton="false"
    >
        <!-- Offered only when there is something to delete, and never pre-ticked:
             the files may be referenced somewhere the CMS cannot see, and this is
             the one action in the dialog that cannot be undone by re-creating the
             document. -->
        <label
            v-if="editableParent?.media?.hlsUrl"
            class="mt-3 flex cursor-pointer select-none items-start gap-2 text-sm text-zinc-700 dark:text-zinc-300"
            data-test="delete-media-files"
        >
            <input v-model="deleteMediaFiles" type="checkbox" class="mt-0.5 h-4 w-4" />
            <span>
                Also delete the media files from storage
                <span
                    class="mt-0.5 block break-all font-mono text-xs text-zinc-500 dark:text-zinc-400"
                >
                    {{ editableParent.media.hlsUrl }}
                </span>
            </span>
        </label>
    </LDialog>
    <LDialog
        v-model:open="showReplaceMediaModal"
        :title="deletesMedia ? 'Delete the video?' : 'Replace the video?'"
        :description="
            deletesMedia
                ? 'Saving deletes this video\'s files from storage, unless another document still uses them. This cannot be undone.'
                : 'Saving deletes the current video\'s files from storage, unless another document still uses them. This cannot be undone.'
        "
        :primaryAction="
            async () => {
                showReplaceMediaModal = false;
                await persistChanges();
            }
        "
        :secondaryAction="() => (showReplaceMediaModal = false)"
        primaryButtonText="Save and delete files"
        secondaryButtonText="Cancel"
        context="danger"
        :showClosingButton="false"
    >
        <p
            class="mt-3 break-all font-mono text-xs text-zinc-500 dark:text-zinc-400"
            data-test="replace-media-url"
        >
            {{ existingParent?.media?.hlsUrl }}
        </p>
    </LDialog>
    <LDialog
        v-model:open="showDuplicateModal"
        :title="`Duplicate ${props.tagOrPostType} and all translations`"
        :description="`Are you sure you want to duplicate this ${props.tagOrPostType} and all the translations without saving? Consider saving this ${props.tagOrPostType} before continuing to not lose changes.`"
        :primaryAction="
            async () => {
                await duplicate();
                showDuplicateModal = false;
            }
        "
        :secondaryAction="() => (showDuplicateModal = false)"
        primaryButtonText="Duplicate"
        secondaryButtonText="Cancel"
        context="danger"
    >
        <label
            class="mt-3 flex cursor-pointer select-none items-start gap-2 text-sm text-zinc-700 dark:text-zinc-300"
            data-test="duplicate-image-toggle"
        >
            <input v-model="duplicateImageOnCopy" type="checkbox" class="mt-0.5 h-4 w-4" />
            <span>Duplicate image</span>
        </label>
    </LDialog>
</template>
