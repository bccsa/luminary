import type { AclPermission, DocType, GroupDto } from "luminary-shared";
import { isAclFilterActive, type AclFilter } from "./aclFilter";
import { availablePermissionsPerDocType } from "./permissions";

/** The selected permissions that can be granted on a doc type at all. */
const applicablePermissions = (type: DocType, permissions: AclPermission[]) => {
    const available: AclPermission[] =
        availablePermissionsPerDocType[type as keyof typeof availablePermissionsPerDocType] ?? [];
    return permissions.filter((p) => available.includes(p));
};

/** Groups and graph edges matching an ACL filter, following the API's permission inheritance. */
export type EffectiveAccess = {
    /** Groups whose members hold the filtered access */
    accessorIds: Set<string>;
    /** Groups the filtered access applies to */
    targetIds: Set<string>;
    /** Edges (`e-${source}__${target}`) carrying a matching ACL entry */
    directEdgeIds: Set<string>;
    /** Edges along which matching access is inherited */
    inheritedEdgeIds: Set<string>;
    /** Every matching accessor/target pair with the edges on its routes */
    pairs: AccessPair[];
};

export type AccessPair = {
    accessor: string;
    target: string;
    /** Groups the accessor's matching entries are on; the target itself when access is direct */
    vias: string[];
    directEdgeIds: Set<string>;
    inheritedEdgeIds: Set<string>;
};

const emptyAccess = (): EffectiveAccess => ({
    accessorIds: new Set(),
    targetIds: new Set(),
    directEdgeIds: new Set(),
    inheritedEdgeIds: new Set(),
    pairs: [],
});

function fromPairs(pairs: AccessPair[]): EffectiveAccess {
    const access = emptyAccess();
    access.pairs = pairs;
    for (const pair of pairs) {
        access.accessorIds.add(pair.accessor);
        access.targetIds.add(pair.target);
        pair.directEdgeIds.forEach((id) => access.directEdgeIds.add(id));
        pair.inheritedEdgeIds.forEach((id) => access.inheritedEdgeIds.add(id));
    }
    access.directEdgeIds.forEach((id) => access.inheritedEdgeIds.delete(id));
    return access;
}

/** Narrows the filtered access to the pairs a group takes part in, as accessor or target. */
export function focusEffectiveAccess(access: EffectiveAccess, groupId: string): EffectiveAccess {
    return fromPairs(
        access.pairs.filter((pair) => pair.accessor === groupId || pair.target === groupId),
    );
}

const edgeId = (source: string, target: string) => `e-${source}__${target}`;

/**
 * Who holds the filtered access on which groups. As in the API's permission system, an entry for
 * accessor P on group G grants the same access on every group G reaches, whatever doc type G's
 * own onward entries carry. A doc type must hold every selected permission it offers, unioned
 * over every route; a doc type offering none of them does not match.
 */
export function computeEffectiveAccess(groups: GroupDto[], filter: AclFilter): EffectiveAccess {
    if (!isAclFilterActive(filter)) return emptyAccess();

    const ids = new Set(groups.map((group) => group._id));
    const forward = new Map<string, Set<string>>();
    const backward = new Map<string, Set<string>>();
    const edges: [string, string][] = [];
    for (const group of groups) {
        for (const entry of group.acl) {
            if (!entry.permission.length || !ids.has(entry.groupId) || entry.groupId === group._id)
                continue;
            if (forward.get(entry.groupId)?.has(group._id)) continue;
            if (!forward.has(entry.groupId)) forward.set(entry.groupId, new Set());
            if (!backward.has(group._id)) backward.set(group._id, new Set());
            forward.get(entry.groupId)!.add(group._id);
            backward.get(group._id)!.add(entry.groupId);
            edges.push([entry.groupId, group._id]);
        }
    }

    const reachCache = new Map<Map<string, Set<string>>, Map<string, Set<string>>>();
    const reach = (adjacency: Map<string, Set<string>>, start: string): Set<string> => {
        if (!reachCache.has(adjacency)) reachCache.set(adjacency, new Map());
        const cache = reachCache.get(adjacency)!;
        const cached = cache.get(start);
        if (cached) return cached;

        const seen = new Set<string>();
        const queue = [...(adjacency.get(start) ?? [])];
        while (queue.length) {
            const id = queue.shift()!;
            if (seen.has(id)) continue;
            seen.add(id);
            adjacency.get(id)?.forEach((next) => queue.push(next));
        }
        cache.set(start, seen);
        return seen;
    };

    type Grant = { permissions: Set<AclPermission>; via: Set<string> };
    // accessor -> target -> doc type -> grant
    const grants = new Map<string, Map<string, Map<DocType, Grant>>>();
    const addGrant = (
        accessor: string,
        target: string,
        type: DocType,
        permissions: AclPermission[],
        via: string,
    ) => {
        if (!grants.has(accessor)) grants.set(accessor, new Map());
        const byTarget = grants.get(accessor)!;
        if (!byTarget.has(target)) byTarget.set(target, new Map());
        const byType = byTarget.get(target)!;
        if (!byType.has(type)) byType.set(type, { permissions: new Set(), via: new Set() });
        const grant = byType.get(type)!;
        permissions.forEach((p) => grant.permissions.add(p));
        // Only routes that contribute a selected permission are drawn
        const required = applicablePermissions(type, filter.permissions);
        if (!required.length || permissions.some((p) => required.includes(p))) grant.via.add(via);
    };

    for (const group of groups) {
        for (const entry of group.acl) {
            if (!entry.permission.length || !ids.has(entry.groupId)) continue;
            if (filter.types.length && !filter.types.includes(entry.type)) continue;

            addGrant(entry.groupId, group._id, entry.type, entry.permission, group._id);
            reach(forward, group._id).forEach((target) =>
                addGrant(entry.groupId, target, entry.type, entry.permission, group._id),
            );
        }
    }

    const pairs: AccessPair[] = [];
    grants.forEach((byTarget, accessor) =>
        byTarget.forEach((byType, target) => {
            const vias = new Set<string>();
            byType.forEach((grant, type) => {
                // A doc type is only asked for the selected permissions it offers, so selecting
                // e.g. Publish does not rule out Auth Provider access
                const required = applicablePermissions(type, filter.permissions);
                if (filter.permissions.length && !required.length) return;
                if (required.every((p) => grant.permissions.has(p)))
                    grant.via.forEach((via) => vias.add(via));
            });
            if (!vias.size) return;

            const pair: AccessPair = {
                accessor,
                target,
                vias: [...vias],
                directEdgeIds: new Set(),
                inheritedEdgeIds: new Set(),
            };
            pairs.push(pair);

            vias.forEach((via) => {
                if (via !== accessor) pair.directEdgeIds.add(edgeId(accessor, via));
                if (via === target) return;

                // Edges on a route via -> ... -> target
                const fromVia = new Set([via, ...reach(forward, via)]);
                const toTarget = new Set([target, ...reach(backward, target)]);
                edges.forEach(([source, dest]) => {
                    if (
                        fromVia.has(source) &&
                        toTarget.has(source) &&
                        fromVia.has(dest) &&
                        toTarget.has(dest)
                    )
                        pair.inheritedEdgeIds.add(edgeId(source, dest));
                });
            });
        }),
    );

    return fromPairs(pairs);
}
