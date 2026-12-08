<script setup lang="ts">
import type { AclPermission, DocType } from "luminary-shared";
import { DocumentTextIcon, KeyIcon } from "@heroicons/vue/24/outline";
import LCombobox from "@/components/forms/LCombobox.vue";
import { computed } from "vue";
import { docTypeFilterOptions, permissionOptionsFor } from "../aclFilter";

const docTypes = defineModel<DocType[]>("docTypes", { required: true });
const permissions = defineModel<AclPermission[]>("permissions", { required: true });
const permissionOptions = computed(() => permissionOptionsFor(docTypes.value));
</script>

<template>
    <div class="pointer-events-auto flex shrink-0 items-start gap-2" data-test="graph-acl-filter">
        <LCombobox
            :options="docTypeFilterOptions"
            v-model:selected-options="docTypes"
            :show-selected-in-dropdown="false"
            :show-selected-labels="false"
            inline-tags
            placeholder="Doc type"
            :icon="DocumentTextIcon"
            class="min-w-40 max-w-xs shadow-sm"
            data-test="graph-filter-doc-types"
        />
        <LCombobox
            :options="permissionOptions"
            v-model:selected-options="permissions"
            :show-selected-in-dropdown="false"
            :show-selected-labels="false"
            inline-tags
            placeholder="Permission"
            :icon="KeyIcon"
            class="min-w-40 max-w-xs shadow-sm"
            data-test="graph-filter-permissions"
        />
    </div>
</template>
