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

const allPermissions = [...new Set(Object.values(availablePermissionsPerDocType).flat())];

/** Permissions any of the doc types offers; every permission when no doc type is chosen. */
function offeredPermissions(types: DocType[]): Set<AclPermission> {
    if (!types.length) return new Set(allPermissions);
    return new Set(
        types.flatMap(
            (t) =>
                (availablePermissionsPerDocType[t as keyof typeof availablePermissionsPerDocType] ??
                    []) as AclPermission[],
        ),
    );
}

/** Permission picker options limited to what the chosen doc types offer. */
export function permissionOptionsFor(types: DocType[]) {
    const offered = offeredPermissions(types);
    return permissionFilterOptions.filter((o) => offered.has(o.value));
}

/** Drops chosen permissions that none of the chosen doc types offers. */
export function prunePermissions(types: DocType[], permissions: AclPermission[]) {
    const offered = offeredPermissions(types);
    return permissions.filter((p) => offered.has(p));
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** "View + Edit access to Auth Provider documents"; long selections are counted, the chips list them. */
export function describeAccess(f: AclFilter): string {
    const types = !f.types.length
        ? "documents"
        : f.types.length <= 2
          ? `${f.types.map(aclFilterLabel).join(" or ")} documents`
          : `${f.types.length} doc types`;
    if (!f.permissions.length) return `access to ${types}`;
    if (f.permissions.length > 3) return `${f.permissions.length} selected permissions on ${types}`;
    return `${f.permissions.map(aclFilterLabel).join(" + ")} access to ${types}`;
}

type AccessCounts = { accessors: number; targets: number };

const have = (count: number) => `${plural(count, "group")} ${count === 1 ? "has" : "have"}`;

/** One-line summary of what the filter matched, or of a selected group's part in it. */
export function describeAclFilter(
    f: AclFilter,
    counts: AccessCounts,
    selected?: { name: string } & AccessCounts,
): string {
    if (selected) {
        const reaches = selected.targets
            ? `; it has this access to ${plural(selected.targets, "group")}`
            : "";
        return `${selected.name}: ${have(selected.accessors)} this access to it${reaches}.`;
    }
    const access = describeAccess(f);
    if (!counts.accessors) return `No group has ${access}.`;
    return `${have(counts.accessors)} ${access} in ${plural(counts.targets, "group")}. Select a group for details.`;
}
