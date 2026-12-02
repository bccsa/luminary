import { describe, expect, it } from "vitest";
import { AclPermission, DocType } from "luminary-shared";
import { aclFilterLabel, isAclFilterActive, permissionFilterOptions } from "./aclFilter";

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
});
