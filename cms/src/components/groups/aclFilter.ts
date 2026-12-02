import type { AclPermission, DocType } from "luminary-shared";
import { availablePermissionsPerDocType, validDocTypes } from "./permissions";

export type AclFilter = { types: DocType[]; permissions: AclPermission[] };

export function isAclFilterActive(f: AclFilter): boolean {
    return f.types.length > 0 || f.permissions.length > 0;
}

/** "assetPermission" -> "Asset Permission" */
export const aclFilterLabel = (value: string) =>
    value.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());

export const docTypeFilterOptions = validDocTypes.map((t) => ({
    id: t,
    label: aclFilterLabel(t),
    value: t,
}));

export const permissionFilterOptions = [
    ...new Set(Object.values(availablePermissionsPerDocType).flat()),
].map((p) => ({ id: p, label: aclFilterLabel(p), value: p }));
