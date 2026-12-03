<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import {
    accessMap,
    getRest,
    isConnected,
    type EditorialProposalDetail,
    type EditorialProposalSummary,
} from "luminary-shared";
import BasePage from "@/components/BasePage.vue";
import LButton from "@/components/button/LButton.vue";

const route = useRoute();
const proposals = ref<EditorialProposalSummary[]>([]);
const detail = ref<EditorialProposalDetail>();
const nextCursor = ref<string>();
const loadingList = ref(false);
const loadingDetail = ref(false);
const busy = ref(false);
const error = ref("");
const actionError = ref("");
const notice = ref("");
const status = ref("pending");
const comment = ref("");
const confirmed = ref(false);
const cleanupConfirmed = ref(false);
const showHtml = ref(false);
let listRequest = 0;
let detailRequest = 0;
onScopeDispose(() => {
    listRequest++;
    detailRequest++;
});

const selectedId = computed(() => (typeof route.params.id === "string" ? route.params.id : ""));
const visible = computed(() =>
    proposals.value.filter(
        (proposal) => status.value === "all" || proposal.status === status.value,
    ),
);
const fields = computed(() => Object.entries(detail.value?.changes ?? {}));
const fieldLabels: Record<string, string> = {
    title: "Title",
    summary: "Summary",
    author: "Author",
    slug: "Web address",
    seoTitle: "Search title",
    seoString: "Search description",
};
const layoutLabels: Record<string, string> = {
    postType: "Article type",
    verticalTiles: "Vertical tiles",
    showPublicationDate: "Show publication date",
    comingSoon: "Coming soon",
    alwaysOffline: "Available without internet",
    linkedDates: "Link publication dates",
    authorType: "Author type",
    hasImage: "Article images",
    hasMedia: "Shared media",
};
const message = (err: unknown) =>
    err instanceof Error ? err.message : "The request could not be completed. Please try again.";
const date = (value: number) => new Date(value).toLocaleString();

/** Inert parsing for readable text; proposal HTML is never inserted into the page. */
function bodyText(value: string | null) {
    if (value === null) return "Not previously set";
    if (showHtml.value) return value;
    const spaced = value.replace(/<br\s*\/?>|<\/(?:p|h[1-6]|li|blockquote|pre)>/gi, "$&\n");
    const template = document.createElement("template");
    template.innerHTML = spaced;
    template.content
        .querySelectorAll("script, style, iframe, object")
        .forEach((node) => node.remove());
    return template.content.textContent ?? "";
}

// Cache large comparisons while the editor types a review comment.
const bodyComparison = computed(() =>
    detail.value?.text
        ? {
              before: bodyText(detail.value.text.before),
              after: bodyText(detail.value.text.after),
          }
        : undefined,
);

async function loadList(append = false) {
    const request = ++listRequest;
    loadingList.value = true;
    error.value = "";
    try {
        const result = await getRest().listEditorialProposals(
            append ? nextCursor.value : undefined,
        );
        if (request !== listRequest) return;
        proposals.value = append
            ? [
                  ...new Map(
                      [...proposals.value, ...result.proposals].map((proposal) => [
                          proposal.id,
                          proposal,
                      ]),
                  ).values(),
              ]
            : result.proposals;
        nextCursor.value = result.nextCursor;
    } catch (err) {
        if (request === listRequest) error.value = message(err);
    } finally {
        if (request === listRequest) loadingList.value = false;
    }
}

async function loadDetail() {
    const request = ++detailRequest;
    detail.value = undefined;
    confirmed.value = false;
    cleanupConfirmed.value = false;
    comment.value = "";
    if (!selectedId.value) {
        loadingDetail.value = false;
        return;
    }
    loadingDetail.value = true;
    try {
        const id = selectedId.value;
        const result = await getRest().getEditorialProposal(id);
        if (request !== detailRequest) return;
        // Load every bounded body fragment before enabling approval. Never review a partial body.
        let before = result.text?.before ?? null;
        let after = result.text?.after ?? "";
        for (let page = 1; page < (result.text?.totalPages ?? 0); page++) {
            const fragment = await getRest().getEditorialProposal(id, page);
            if (request !== detailRequest) return;
            if (fragment.reviewVersion !== result.reviewVersion || fragment.stale !== result.stale)
                throw new Error("The proposal changed while loading. Reload it before reviewing.");
            if (!fragment.text || fragment.text.page !== page)
                throw new Error("Some proposed text could not be loaded. Reload before reviewing.");
            if (before !== null) before += fragment.text.before ?? "";
            after += fragment.text.after;
        }
        if (result.text) result.text = { ...result.text, before, after };
        detail.value = result;
    } catch (err) {
        if (request === detailRequest) error.value = message(err);
    } finally {
        if (request === detailRequest) loadingDetail.value = false;
    }
}

async function decide(decision: "apply" | "reject") {
    const proposal = detail.value;
    if (
        !proposal ||
        busy.value ||
        !isConnected.value ||
        (decision === "apply" && (!proposal.canApply || !confirmed.value)) ||
        (decision === "apply" && proposal.regroup?.deleteEmptySource && !cleanupConfirmed.value) ||
        (decision === "reject" && (!proposal.canReject || !comment.value.trim()))
    )
        return;
    busy.value = true;
    const context = detailRequest;
    actionError.value = "";
    notice.value = "";
    try {
        const result =
            proposal.kind === "regroup_translation"
                ? await getRest().reviewEditorialProposal(
                      proposal.id,
                      proposal.reviewVersion,
                      decision,
                      comment.value,
                      cleanupConfirmed.value,
                  )
                : await getRest().reviewEditorialProposal(
                      proposal.id,
                      proposal.reviewVersion,
                      decision,
                      comment.value,
                  );
        if (context !== detailRequest) return;
        notice.value =
            result.warning ??
            (result.applied && result.kind === "regroup_translation"
                ? `The translation was regrouped. ${result.regroup?.cleanupReason ?? ""}`
                : result.applied
                  ? "The proposal was approved and the article was updated."
                  : "The proposal was rejected. The article was not changed.");
    } catch (err) {
        if (context === detailRequest) actionError.value = message(err);
    } finally {
        if (context === detailRequest) await Promise.all([loadList(), loadDetail()]);
        busy.value = false;
    }
}

watch(
    [selectedId, isConnected, accessMap],
    () => {
        listRequest++;
        detailRequest++;
        proposals.value = [];
        detail.value = undefined;
        nextCursor.value = undefined;
        loadingList.value = false;
        loadingDetail.value = false;
        actionError.value = "";
        notice.value = "";
        confirmed.value = false;
        if (!isConnected.value) {
            error.value = "Connect to the internet to review proposals.";
            return;
        }
        void loadList();
        void loadDetail();
    },
    { immediate: true, deep: true },
);
</script>

<template>
    <BasePage title="Article proposals" :is-full-width="true">
        <div class="mb-4 flex items-center justify-between gap-3">
            <p>Review suggested article edits before they are applied.</p>
            <LButton
                :disabled="busy || loadingList || loadingDetail || !isConnected"
                @click="
                    loadList();
                    loadDetail();
                "
                >Refresh</LButton
            >
        </div>
        <p
            v-if="error"
            role="alert"
            class="mb-4 rounded bg-red-50 p-3 text-red-800 dark:bg-red-950 dark:text-red-200"
        >
            {{ error }}
        </p>
        <p
            v-if="actionError"
            role="alert"
            class="mb-4 rounded bg-red-50 p-3 text-red-800 dark:bg-red-950 dark:text-red-200"
        >
            {{ actionError }}
        </p>
        <p
            v-if="notice"
            role="status"
            class="mb-4 rounded bg-green-50 p-3 text-green-800 dark:bg-green-950 dark:text-green-200"
        >
            {{ notice }}
        </p>
        <div class="grid gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]">
            <aside aria-label="Proposals">
                <label class="mb-2 block" for="proposal-status">Status</label>
                <select
                    id="proposal-status"
                    v-model="status"
                    class="mb-3 w-full rounded border border-zinc-300 bg-white dark:bg-slate-800"
                >
                    <option value="pending">Pending</option>
                    <option value="applying">Approval in progress</option>
                    <option value="applied">Applied</option>
                    <option value="rejected">Rejected</option>
                    <option value="all">All</option>
                </select>
                <p v-if="loadingList" role="status">Loading proposals…</p>
                <p v-else-if="!visible.length">No matching proposals on the loaded pages.</p>
                <ul class="space-y-2">
                    <li
                        v-for="proposal in visible"
                        :key="proposal.id"
                        class="rounded border border-zinc-200 p-3 dark:border-slate-600"
                    >
                        <RouterLink
                            :to="{ name: 'editorial-proposals', params: { id: proposal.id } }"
                            class="font-semibold underline"
                            :aria-current="selectedId === proposal.id ? 'page' : undefined"
                            >{{ proposal.title }}</RouterLink
                        >
                        <p class="text-sm">
                            {{ proposal.languageName || proposal.language }} · {{ proposal.status }}
                        </p>
                        <p class="text-sm">{{ date(proposal.createdTimeUtc) }}</p>
                    </li>
                </ul>
                <LButton
                    v-if="nextCursor"
                    class="mt-3"
                    :disabled="loadingList || busy"
                    @click="loadList(true)"
                    >Load more</LButton
                >
            </aside>
            <section aria-label="Proposal review" class="min-w-0">
                <p v-if="loadingDetail" role="status">Loading all proposed changes…</p>
                <p v-else-if="!detail">Choose a proposal to compare the suggested changes.</p>
                <template v-else>
                    <h2 class="text-xl font-semibold">{{ detail.title }}</h2>
                    <p>{{ detail.languageName || detail.language }} · {{ detail.status }}</p>
                    <RouterLink
                        :to="{
                            name: 'edit',
                            params: {
                                docType: 'post',
                                tagOrPostType: detail.postType || 'blog',
                                id: detail.parentId,
                                languageCode: detail.languageCode,
                            },
                        }"
                        class="underline"
                        >Open article</RouterLink
                    >
                    <p class="mt-3 whitespace-pre-wrap">
                        <strong>Reason:</strong> {{ detail.reason }}
                    </p>
                    <p class="text-sm">
                        Submitted by {{ detail.createdBy }} on {{ date(detail.createdTimeUtc) }}
                        <span v-if="!detail.regroup">
                            · {{ detail.changedCharacters }} changed characters</span
                        >
                    </p>
                    <div
                        v-if="detail.regroup"
                        class="my-4 space-y-3 rounded border border-zinc-200 p-4 dark:border-slate-600"
                        data-test="regroup-plan"
                    >
                        <h3 class="font-semibold">
                            Move this translation to its matching English article
                        </h3>
                        <div class="grid gap-4 md:grid-cols-2">
                            <div>
                                <h4 class="font-semibold">Source article</h4>
                                <p>{{ detail.regroup.sourceTitle }}</p>
                                <RouterLink
                                    v-if="detail.regroup.cleanup !== 'deleted'"
                                    :to="{
                                        name: 'edit',
                                        params: {
                                            docType: 'post',
                                            tagOrPostType: detail.postType || 'blog',
                                            id: detail.regroup.source.id,
                                            languageCode: detail.languageCode,
                                        },
                                    }"
                                    class="underline"
                                    >Open source article</RouterLink
                                >
                                <p v-else>The empty source article was removed.</p>
                                <p class="break-words text-sm">
                                    Groups: {{ detail.regroup.source.groups.join(", ") }}
                                </p>
                                <p class="break-words text-sm">
                                    Tags: {{ detail.regroup.source.tags.join(", ") || "None" }}
                                </p>
                            </div>
                            <div>
                                <h4 class="font-semibold">Destination English article</h4>
                                <p>{{ detail.regroup.referenceTitle }}</p>
                                <RouterLink
                                    :to="{
                                        name: 'edit',
                                        params: {
                                            docType: 'post',
                                            tagOrPostType: detail.postType || 'blog',
                                            id: detail.regroup.destination.id,
                                        },
                                    }"
                                    class="underline"
                                    >Open destination article</RouterLink
                                >
                                <p class="break-words text-sm">
                                    Groups: {{ detail.regroup.destination.groups.join(", ") }}
                                </p>
                                <p class="break-words text-sm">
                                    Tags: {{ detail.regroup.destination.tags.join(", ") || "None" }}
                                </p>
                            </div>
                        </div>
                        <p>
                            The translation keeps its ID, title, body, web address, publication
                            dates and local media fields. It inherits the destination article's
                            groups, tags and layout.
                        </p>
                        <table class="w-full text-left text-sm">
                            <caption class="mb-2 text-left font-semibold">
                                Inherited settings
                            </caption>
                            <thead>
                                <tr>
                                    <th scope="col">Setting</th>
                                    <th scope="col">Before</th>
                                    <th scope="col">Destination</th>
                                </tr>
                            </thead>
                            <tbody>
                                <tr v-for="(value, key) in detail.regroup.source.layout" :key="key">
                                    <th scope="row" class="py-1 font-normal">
                                        {{ layoutLabels[key] || key }}
                                    </th>
                                    <td>
                                        {{
                                            value === true ? "Yes" : value === false ? "No" : value
                                        }}
                                    </td>
                                    <td>
                                        {{
                                            detail.regroup.destination.layout[key] === true
                                                ? "Yes"
                                                : detail.regroup.destination.layout[key] === false
                                                  ? "No"
                                                  : detail.regroup.destination.layout[key]
                                        }}
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                        <p v-if="detail.regroup.sharedImageChanges">
                            The translation will inherit different article images. Compare both
                            articles before approving. Existing image files will be retained.
                        </p>
                        <p v-if="detail.regroup.cleanupReason">
                            {{ detail.regroup.cleanupReason }}
                        </p>
                        <p v-else-if="detail.regroup.deleteEmptySource">
                            Cleanup requested: remove the old article only if it is still empty,
                            unchanged, owns no media and has no incoming references.
                        </p>
                        <p v-else>The old article will be retained.</p>
                    </div>
                    <p
                        v-if="detail.stale"
                        role="alert"
                        class="my-3 rounded bg-yellow-50 p-3 text-yellow-900 dark:bg-yellow-950 dark:text-yellow-100"
                    >
                        The article changed after this proposal was submitted. Request a new
                        proposal based on the current article. You can still reject this one.
                    </p>
                    <p v-if="detail.reviewedBy" class="my-3">
                        Reviewed by {{ detail.reviewedBy
                        }}<span v-if="detail.reviewedTimeUtc">
                            on {{ date(detail.reviewedTimeUtc) }}</span
                        >. {{ detail.reviewComment }}
                    </p>
                    <div v-for="[field, change] in fields" :key="field" class="my-4">
                        <h3 class="mb-2 font-semibold">{{ fieldLabels[field] || field }}</h3>
                        <div class="grid gap-3 md:grid-cols-2">
                            <div class="rounded border border-zinc-200 p-3 dark:border-slate-600">
                                <h4 class="font-semibold">Before</h4>
                                <p class="whitespace-pre-wrap break-words">
                                    {{ change?.before ?? "Not previously set" }}
                                </p>
                            </div>
                            <div class="rounded border border-zinc-200 p-3 dark:border-slate-600">
                                <h4 class="font-semibold">Proposed</h4>
                                <p class="whitespace-pre-wrap break-words">{{ change?.after }}</p>
                            </div>
                        </div>
                    </div>
                    <div v-if="detail.text" class="my-4">
                        <h3 class="font-semibold">Article text</h3>
                        <label class="my-2 flex items-center gap-2"
                            ><input v-model="showHtml" type="checkbox" />Show formatting
                            markup</label
                        >
                        <div class="grid gap-3 md:grid-cols-2">
                            <div class="rounded border border-zinc-200 p-3 dark:border-slate-600">
                                <h4 class="font-semibold">Before</h4>
                                <pre
                                    class="max-h-96 overflow-auto whitespace-pre-wrap break-words font-sans"
                                    >{{ bodyComparison?.before }}</pre>
                            </div>
                            <div class="rounded border border-zinc-200 p-3 dark:border-slate-600">
                                <h4 class="font-semibold">Proposed</h4>
                                <pre
                                    class="max-h-96 overflow-auto whitespace-pre-wrap break-words font-sans"
                                    >{{ bodyComparison?.after }}</pre>
                            </div>
                        </div>
                    </div>
                    <div
                        v-if="detail.canApply || detail.canReject"
                        class="mt-6 space-y-3 rounded border border-zinc-200 p-4 dark:border-slate-600"
                    >
                        <label class="block" for="review-comment"
                            >Review comment (required when rejecting)</label
                        >
                        <textarea
                            id="review-comment"
                            v-model="comment"
                            maxlength="2000"
                            rows="3"
                            class="w-full rounded border border-zinc-300 bg-white dark:bg-slate-800"
                            :disabled="busy"
                        />
                        <p v-if="detail.impact === 'published' && detail.canApply">
                            Approving will immediately update published content.
                        </p>
                        <label v-if="detail.canApply" class="flex items-start gap-2"
                            ><input
                                v-model="confirmed"
                                data-test="confirm-proposal"
                                type="checkbox"
                                :disabled="busy"
                            />{{
                                detail.kind === "regroup_translation"
                                    ? "I have checked that these translations match and reviewed the inherited settings."
                                    : "I have reviewed all proposed changes and want to apply this edit to the article."
                            }}</label
                        >
                        <label
                            v-if="detail.canApply && detail.regroup?.deleteEmptySource"
                            class="flex items-start gap-2"
                            ><input
                                v-model="cleanupConfirmed"
                                data-test="confirm-regroup-cleanup"
                                type="checkbox"
                                :disabled="busy"
                            />I also approve removing the old article if it is empty and safe to
                            remove. No storage files will be deleted.</label
                        >
                        <div class="flex flex-wrap gap-3">
                            <LButton
                                v-if="detail.canApply"
                                data-test="apply-proposal"
                                variant="primary"
                                :disabled="
                                    busy ||
                                    !confirmed ||
                                    !isConnected ||
                                    (detail.regroup?.deleteEmptySource && !cleanupConfirmed)
                                "
                                @click="decide('apply')"
                                >{{
                                    detail.status === "applying"
                                        ? "Finish approval"
                                        : "Approve and apply"
                                }}</LButton
                            >
                            <LButton
                                v-if="detail.canReject"
                                data-test="reject-proposal"
                                context="danger"
                                :disabled="busy || !comment.trim() || !isConnected"
                                @click="decide('reject')"
                                >Reject proposal</LButton
                            >
                        </div>
                    </div>
                    <p v-else class="mt-4">{{ detail.nextStep }}</p>
                    <p
                        v-if="detail.status === 'pending' && !detail.canApply && !detail.stale"
                        class="mt-3"
                    >
                        Your current permissions do not allow you to apply this proposal.
                    </p>
                </template>
            </section>
        </div>
    </BasePage>
</template>
