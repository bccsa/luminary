import { describe, expect, it } from "vitest";
import { AclPermission, DocType, type GroupAclEntryDto, type GroupDto } from "luminary-shared";
import { computeEffectiveAccess, focusEffectiveAccess } from "../effectiveAccess";

const entry = (groupId: string, type: DocType, permission: AclPermission[]): GroupAclEntryDto =>
    ({ groupId, type, permission }) as GroupAclEntryDto;

const group = (_id: string, acl: GroupAclEntryDto[] = []) =>
    ({ _id, type: DocType.Group, name: _id, acl }) as unknown as GroupDto;

const { View, Edit } = AclPermission;
const sorted = (s: Set<string>) => [...s].sort();

describe("computeEffectiveAccess", () => {
    it("returns nothing when no filter is active", () => {
        const groups = [group("p"), group("g", [entry("p", DocType.Tag, [View])])];
        const result = computeEffectiveAccess(groups, { types: [], permissions: [] });
        expect(result.accessorIds.size).toBe(0);
        expect(result.targetIds.size).toBe(0);
    });

    it("matches a direct entry", () => {
        const groups = [group("p"), group("g", [entry("p", DocType.Tag, [View])])];
        const result = computeEffectiveAccess(groups, {
            types: [DocType.Tag],
            permissions: [View],
        });
        expect(sorted(result.accessorIds)).toEqual(["p"]);
        expect(sorted(result.targetIds)).toEqual(["g"]);
        expect(sorted(result.directEdgeIds)).toEqual(["e-p__g"]);
        expect(result.inheritedEdgeIds.size).toBe(0);
    });

    it("inherits through an onward edge of another doc type", () => {
        // p can view Tags in g; g reaches h through a Post-only entry, so p can view Tags in h
        const groups = [
            group("p"),
            group("g", [entry("p", DocType.Tag, [View])]),
            group("h", [entry("g", DocType.Post, [View])]),
        ];
        const result = computeEffectiveAccess(groups, {
            types: [DocType.Tag],
            permissions: [View],
        });
        expect(sorted(result.accessorIds)).toEqual(["p"]);
        expect(sorted(result.targetIds)).toEqual(["g", "h"]);
        expect(sorted(result.directEdgeIds)).toEqual(["e-p__g"]);
        expect(sorted(result.inheritedEdgeIds)).toEqual(["e-g__h"]);
    });

    it("does not count g's own Post access as Tag access", () => {
        const groups = [
            group("p"),
            group("g", [entry("p", DocType.Tag, [View])]),
            group("h", [entry("g", DocType.Post, [View])]),
        ];
        const result = computeEffectiveAccess(groups, { types: [DocType.Tag], permissions: [] });
        expect(result.accessorIds.has("g")).toBe(false);
    });

    it("follows multiple hops", () => {
        const groups = [
            group("p"),
            group("a", [entry("p", DocType.Group, [Edit])]),
            group("b", [entry("a", DocType.Post, [View])]),
            group("c", [entry("b", DocType.Tag, [View])]),
        ];
        const result = computeEffectiveAccess(groups, {
            types: [DocType.Group],
            permissions: [Edit],
        });
        expect(sorted(result.targetIds)).toEqual(["a", "b", "c"]);
        expect(sorted(result.inheritedEdgeIds)).toEqual(["e-a__b", "e-b__c"]);
    });

    it("requires all selected permissions, unioned over routes", () => {
        // p views Tags in h via g1 and edits Tags in h via g2
        const groups = [
            group("p"),
            group("g1", [entry("p", DocType.Tag, [View])]),
            group("g2", [entry("p", DocType.Tag, [Edit])]),
            group("h", [entry("g1", DocType.Post, [View]), entry("g2", DocType.Post, [View])]),
        ];
        const both = computeEffectiveAccess(groups, {
            types: [DocType.Tag],
            permissions: [View, Edit],
        });
        expect(sorted(both.targetIds)).toEqual(["h"]);
        expect(sorted(both.directEdgeIds)).toEqual(["e-p__g1", "e-p__g2"]);

        const g1Only = computeEffectiveAccess(groups.slice(0, 2), {
            types: [DocType.Tag],
            permissions: [View, Edit],
        });
        expect(g1Only.targetIds.size).toBe(0);
    });

    it("does not mix permissions across doc types", () => {
        const groups = [
            group("p"),
            group("g", [entry("p", DocType.Tag, [View]), entry("p", DocType.Post, [Edit])]),
        ];
        const result = computeEffectiveAccess(groups, { types: [], permissions: [View, Edit] });
        expect(result.targetIds.size).toBe(0);
    });

    it("handles cycles and self entries", () => {
        const groups = [
            group("a", [entry("a", DocType.Tag, [View]), entry("b", DocType.Post, [View])]),
            group("b", [entry("a", DocType.Tag, [View])]),
        ];
        const result = computeEffectiveAccess(groups, {
            types: [DocType.Tag],
            permissions: [View],
        });
        expect(sorted(result.accessorIds)).toEqual(["a"]);
        expect(sorted(result.targetIds)).toEqual(["a", "b"]);
        expect(sorted(result.directEdgeIds)).toEqual(["e-a__b"]);
    });

    it("ignores entries for unknown groups and empty permissions", () => {
        const groups = [
            group("g", [entry("missing", DocType.Tag, [View]), entry("g", DocType.Tag, [])]),
        ];
        const result = computeEffectiveAccess(groups, { types: [DocType.Tag], permissions: [] });
        expect(result.targetIds.size).toBe(0);
    });

    it("focuses on the access a selected group takes part in", () => {
        const groups = [
            group("p"),
            group("q"),
            group("g", [entry("p", DocType.Tag, [View])]),
            group("h", [entry("g", DocType.Post, [View])]),
            group("x", [entry("q", DocType.Tag, [View])]),
        ];
        const all = computeEffectiveAccess(groups, { types: [DocType.Tag], permissions: [View] });

        const onH = focusEffectiveAccess(all, "h");
        expect(sorted(onH.accessorIds)).toEqual(["p"]);
        expect(sorted(onH.targetIds)).toEqual(["h"]);
        expect(sorted(onH.directEdgeIds)).toEqual(["e-p__g"]);
        expect(sorted(onH.inheritedEdgeIds)).toEqual(["e-g__h"]);
        expect(onH.pairs.map((pair) => pair.vias)).toEqual([["g"]]);

        const fromQ = focusEffectiveAccess(all, "q");
        expect(sorted(fromQ.targetIds)).toEqual(["x"]);
        expect(fromQ.directEdgeIds.has("e-p__g")).toBe(false);
    });

    it("only asks each doc type for the selected permissions it offers", () => {
        const groups = [
            group("sa"),
            group("g", [
                entry("sa", DocType.AuthProvider, [View, Edit, AclPermission.Delete]),
                entry("sa", DocType.Tag, [View]),
            ]),
        ];
        // Publish does not exist for Auth Provider, so View + Edit + Delete is enough there
        const authProvider = computeEffectiveAccess(groups, {
            types: [DocType.AuthProvider],
            permissions: [View, Edit, AclPermission.Delete, AclPermission.Publish],
        });
        expect(sorted(authProvider.targetIds)).toEqual(["g"]);

        // Tag offers Publish, which sa lacks
        const tag = computeEffectiveAccess(groups, {
            types: [DocType.Tag],
            permissions: [View, AclPermission.Publish],
        });
        expect(tag.targetIds.size).toBe(0);

        // Group offers none of the selected permissions
        const none = computeEffectiveAccess(
            [group("sa"), group("g", [entry("sa", DocType.Group, [View])])],
            { types: [], permissions: [AclPermission.Publish] },
        );
        expect(none.targetIds.size).toBe(0);
    });
});
