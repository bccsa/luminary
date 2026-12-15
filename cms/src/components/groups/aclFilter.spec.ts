import { describe, expect, it } from "vitest";
import { AclPermission, DocType } from "luminary-shared";
import {
    aclFilterLabel,
    describeAclFilter,
    isAclFilterActive,
    permissionFilterOptions,
    permissionOptionsFor,
    prunePermissions,
} from "./aclFilter";

describe("aclFilter", () => {
    it("is inactive only when no doc type or permission is selected", () => {
        expect(isAclFilterActive({ types: [], permissions: [] })).toBe(false);
        expect(isAclFilterActive({ types: [DocType.Tag], permissions: [] })).toBe(true);
        expect(isAclFilterActive({ types: [], permissions: [AclPermission.View] })).toBe(true);
    });

    it("labels camel-cased values", () => {
        expect(aclFilterLabel("authProvider")).toBe("Auth Provider");
    });

    it("lists each permission once", () => {
        const ids = permissionFilterOptions.map((o) => o.id);
        expect(new Set(ids).size).toBe(ids.length);
    });

    it("only offers permissions the chosen doc types have", () => {
        const ids = permissionOptionsFor([DocType.AuthProvider]).map((o) => o.id);
        expect(ids).toContain(AclPermission.Assign);
        expect(ids).not.toContain(AclPermission.Publish);
        expect(permissionOptionsFor([])).toEqual(permissionFilterOptions);
    });

    it("drops chosen permissions the doc types don't offer", () => {
        expect(
            prunePermissions([DocType.AuthProvider], [AclPermission.View, AclPermission.Publish]),
        ).toEqual([AclPermission.View]);
        expect(
            prunePermissions([DocType.AuthProvider, DocType.Tag], [AclPermission.Publish]),
        ).toEqual([AclPermission.Publish]);
    });

    it("describes the result in words", () => {
        const f = {
            types: [DocType.AuthProvider],
            permissions: [AclPermission.View, AclPermission.Edit],
        };
        expect(describeAclFilter(f, { accessors: 1, targets: 3 })).toBe(
            "1 group has View + Edit access to Auth Provider documents in 3 groups. Select a group for details.",
        );
        expect(describeAclFilter(f, { accessors: 0, targets: 0 })).toBe(
            "No group has View + Edit access to Auth Provider documents.",
        );
        expect(
            describeAclFilter(
                { types: [], permissions: [] },
                { accessors: 2, targets: 2 },
                {
                    name: "Editors",
                    accessors: 2,
                    targets: 0,
                },
            ),
        ).toBe("Editors: 2 groups have this access to it.");
        expect(
            describeAclFilter(
                {
                    types: [DocType.Tag, DocType.Post, DocType.Group],
                    permissions: [
                        AclPermission.View,
                        AclPermission.Edit,
                        AclPermission.Delete,
                        AclPermission.Share,
                    ],
                },
                { accessors: 2, targets: 5 },
            ),
        ).toBe(
            "2 groups have 4 selected permissions on 3 doc types in 5 groups. Select a group for details.",
        );
    });
});
