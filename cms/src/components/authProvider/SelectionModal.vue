<script setup lang="ts">
import LModal from "../modals/LModal.vue";
import { ExclamationTriangleIcon } from "@heroicons/vue/24/outline";
import { loginWithProvider } from "@/auth";
import { DocType, type AuthProviderDto, useSharedHybridQuery } from "luminary-shared";
import { computed } from "vue";
import { storageSelection } from "@/composables/storageSelection";

const isVisible = defineModel<boolean>("isVisible");
const storage = storageSelection();

// Auth-provider list; sort by sortIndex in a computed (sortIndex is unindexed).
const allProviders = useSharedHybridQuery<AuthProviderDto>(
    () => ({ selector: { type: DocType.AuthProvider } }),
    { live: true },
);

const providers = computed(() =>
    [...allProviders.value].sort((a, b) => (a.sortIndex ?? 0) - (b.sortIndex ?? 0)),
);

const hasIcon = (provider: AuthProviderDto) =>
    provider.imageData?.fileCollections?.some((fc) => fc.imageFiles?.length > 0) ?? false;

const getIconUrl = (provider: AuthProviderDto): string | undefined => {
    if (provider.icon) return provider.icon;
    const file = provider.imageData?.fileCollections?.[0]?.imageFiles?.[0];
    if (!file || !provider.imageBucketId) return undefined;
    const bucket = storage.getBucketById(provider.imageBucketId);
    if (!bucket) return undefined;
    return `${bucket.publicUrl}/${file.filename}`;
};

const handleProviderSelect = (provider: AuthProviderDto) => {
    loginWithProvider(provider);
};
</script>

<template>
    <LModal
        heading="Sign in"
        v-model:isVisible="isVisible"
        :showClosingButton="false"
        :preventClose="true"
    >
        <div class="flex flex-col gap-3 py-2">
            <button
                v-for="provider in providers"
                :key="provider._id"
                class="group relative flex h-full w-full items-center gap-3 overflow-hidden rounded-lg border border-zinc-200 bg-white px-4 py-5 hover:shadow-sm dark:border-slate-700 dark:bg-slate-700"
                :style="
                    provider.backgroundColor
                        ? {
                              backgroundColor: provider.backgroundColor,
                              borderColor: provider.backgroundColor,
                              color: provider.textColor,
                          }
                        : {}
                "
                @click="handleProviderSelect(provider)"
            >
                <div
                    class="pointer-events-none absolute inset-0 bg-white opacity-0 group-hover:opacity-20"
                ></div>
                <!-- Labels are optional; use the name or domain to keep the sign-in option readable. -->
                <div
                    v-if="hasIcon(provider)"
                    class="flex size-9 shrink-0 items-center justify-center gap-1"
                    :style="
                        provider.iconOpacity != null && provider.iconOpacity !== 1
                            ? { opacity: provider.iconOpacity }
                            : undefined
                    "
                >
                    <img
                        v-if="getIconUrl(provider)"
                        :src="getIconUrl(provider)"
                        :alt="provider.label || provider.displayName || provider.domain"
                        class="h-5 w-5 object-contain"
                    />
                </div>
                <span
                    class="text-start text-[15px] font-medium text-zinc-700 group-hover:text-zinc-900 dark:text-zinc-100 dark:group-hover:text-zinc-100"
                    :style="provider.textColor ? { color: provider.textColor } : {}"
                >
                    {{ provider.label || provider.displayName || provider.domain }}
                </span>
            </button>

            <div
                v-if="providers.length === 0"
                class="flex flex-col items-center justify-center py-8 text-center"
            >
                <div class="mb-3 rounded-full bg-zinc-100 p-3 dark:bg-slate-700">
                    <ExclamationTriangleIcon class="h-6 w-6 text-zinc-400 dark:text-zinc-500" />
                </div>
                <p class="text-sm text-zinc-500 dark:text-zinc-400">
                    No sign-in methods available.
                </p>
            </div>
        </div>
    </LModal>
</template>
