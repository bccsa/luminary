import { GroupAclEntryDto } from "../dto/GroupAclEntryDto";
import { AclPermission, DocType } from "../enums";

// Define permissions per DocType.
// CmsView is assignable on every CMS-managed doc type: it gates CMS-scoped (cms:true)
// visibility/sync, including drafts and expired Content. The app uses plain View.
// McpView gates the same visibility for the MCP server (AI clients); it always implies CmsView.
const availablePermissionsPerDocType = {
    [DocType.Group]: [
        AclPermission.View,
        AclPermission.Edit,
        AclPermission.Delete,
        AclPermission.Assign,
        AclPermission.CmsView,
        AclPermission.McpView,
    ],
    [DocType.Language]: [
        AclPermission.View,
        AclPermission.Edit,
        AclPermission.Delete,
        AclPermission.Assign,
        AclPermission.Translate,
        AclPermission.CmsView,
        AclPermission.McpView,
    ],
    [DocType.Post]: [
        AclPermission.View,
        AclPermission.Edit,
        AclPermission.Delete,
        AclPermission.Translate,
        AclPermission.Publish,
        AclPermission.Share,
        AclPermission.Download,
        AclPermission.CmsView,
        AclPermission.McpView,
    ],
    [DocType.Tag]: [
        AclPermission.View,
        AclPermission.Edit,
        AclPermission.Delete,
        AclPermission.Assign,
        AclPermission.Translate,
        AclPermission.Publish,
        AclPermission.Share,
        AclPermission.Download,
        AclPermission.CmsView,
        AclPermission.McpView,
    ],
    [DocType.User]: [
        AclPermission.View,
        AclPermission.Edit,
        AclPermission.Delete,
        AclPermission.CmsView,
        AclPermission.McpView,
    ],
    [DocType.Redirect]: [
        AclPermission.View,
        AclPermission.Edit,
        AclPermission.Delete,
        AclPermission.CmsView,
        AclPermission.McpView,
    ],
    [DocType.Storage]: [
        AclPermission.View,
        AclPermission.Edit,
        AclPermission.Assign,
        AclPermission.Delete,
        AclPermission.CmsView,
        AclPermission.McpView,
    ],
    [DocType.AuthProvider]: [
        AclPermission.View,
        AclPermission.Edit,
        AclPermission.Delete,
        AclPermission.Assign,
        AclPermission.CmsView,
        AclPermission.McpView,
    ],
    [DocType.AutoGroupMappings]: [
        AclPermission.View,
        AclPermission.Edit,
        AclPermission.Delete,
        AclPermission.Assign,
        AclPermission.CmsView,
        AclPermission.McpView,
    ],
    [DocType.DefaultAffinity]: [
        AclPermission.View,
        AclPermission.Edit,
        AclPermission.CmsView,
        AclPermission.McpView,
    ],
};

// Derived from the map keys, NOT the DocType enum — so omitting Crypto/Sidecar
// here is load-bearing: no ACL can grant view on them, so no client joins a
// crypto-*/sidecar-* room.
const validDocTypes = Object.keys(availablePermissionsPerDocType) as DocType[];

/**
 * Permissions only the CMS acts on — the app consumes View alone. None of these can be exercised
 * without CmsView, so granting one implies it.
 */
export const cmsOnlyPermissions = [
    AclPermission.Edit,
    AclPermission.Delete,
    AclPermission.Assign,
    AclPermission.Translate,
    AclPermission.Publish,
];

// Check if a permission is available for a given DocType
function isPermissionAvailable(docType: DocType, aclPermission: AclPermission): boolean {
    if (!validDocTypes.includes(docType)) return false;

    return availablePermissionsPerDocType[docType].includes(aclPermission);
}

// Validate an ACL entry and return the validated entry
function validateAclEntry(aclEntry: GroupAclEntryDto): void {
    // A CMS-only permission implies CMS visibility. Adding it rather than stripping the permission
    // keeps entries from clients that don't send CmsView working (ADR 0005). McpView implies it too,
    // so MCP access can never reach further than CMS access.
    if (
        (aclEntry.permission.some((p) => cmsOnlyPermissions.includes(p)) ||
            aclEntry.permission.includes(AclPermission.McpView)) &&
        !aclEntry.permission.includes(AclPermission.CmsView)
    ) {
        aclEntry.permission.push(AclPermission.CmsView);
    }

    // No other permission can be exercised without one of the visibility permissions
    if (
        !aclEntry.permission.includes(AclPermission.View) &&
        !aclEntry.permission.includes(AclPermission.CmsView)
    ) {
        aclEntry.permission = [];
    }

    if (
        aclEntry.type == DocType.Group &&
        !aclEntry.permission.includes(AclPermission.Assign) &&
        aclEntry.permission.includes(AclPermission.Edit)
    ) {
        aclEntry.permission.splice(aclEntry.permission.indexOf(AclPermission.Edit), 1);
    }

    if (
        aclEntry.type == DocType.Group &&
        aclEntry.permission.includes(AclPermission.Edit) &&
        !aclEntry.permission.includes(AclPermission.Assign)
    ) {
        aclEntry.permission.push(AclPermission.Assign);
    }

    aclEntry.permission = aclEntry.permission.filter((permission) =>
        isPermissionAvailable(aclEntry.type, permission),
    );
}

// Remove ACL entries with no permissions and remove invalid permissions
function compactAclEntries(aclEntries: GroupAclEntryDto[]): GroupAclEntryDto[] {
    return aclEntries.filter((a) => {
        a.permission = a.permission
            .filter((permission) => isPermissionAvailable(a.type, permission))
            .sort();

        return a.permission.length > 0 && validDocTypes.includes(a.type);
    });
}

/**
 * Validates an ACL and returns the validated & compacted ACL. (This function removes invalid data from an ACL)
 */
export function validateAcl(acl: GroupAclEntryDto[]) {
    const _acl: GroupAclEntryDto[] = JSON.parse(JSON.stringify(acl));

    _acl.forEach((aclEntry) => validateAclEntry(aclEntry));
    return compactAclEntries(_acl);
}
