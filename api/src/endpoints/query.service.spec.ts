import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { HttpException, HttpStatus } from "@nestjs/common";
import { QueryService } from "./query.service";
import { DbService } from "../db/db.service";
import { WINSTON_MODULE_PROVIDER } from "nest-winston";
import type { Logger } from "winston";
import { AclPermission, DocType, PublishStatus } from "../enums";
import { MongoQueryDto } from "../dto/MongoQueryDto";
import { MongoSelectorDto } from "../dto/MongoSelectorDto";
import * as permissions from "../permissions/permissions.service";
import { MAX_ID_FANOUT, MAX_PARENT_FANOUT } from "../util/queryIdFanout";

describe("QueryService", () => {
    let service: QueryService;
    let dbService: { executeFindQuery: jest.Mock; on: jest.Mock };
    let logger: Logger;

    const mockUser = {
        accessMap: new Map(),
    } as any;

    beforeEach(async () => {
        dbService = {
            executeFindQuery: jest.fn().mockResolvedValue({ docs: [] }),
            on: jest.fn(),
        } as any;
        logger = { info: jest.fn(), error: jest.fn() } as unknown as Logger;

        jest.spyOn(permissions.PermissionSystem, "accessMapToGroups").mockReturnValue({} as any);

        const moduleRef = await Test.createTestingModule({
            providers: [
                QueryService,
                { provide: DbService, useValue: dbService },
                { provide: WINSTON_MODULE_PROVIDER, useValue: logger },
            ],
        }).compile();

        service = moduleRef.get(QueryService);

        // Wait for constructor's language loading call to complete
        await new Promise((resolve) => setImmediate(resolve));

        // Reset mock after constructor call
        dbService.executeFindQuery.mockClear();
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    function makeQuery(selectorInit: (s: MongoSelectorDto) => void): MongoQueryDto {
        const selector = new MongoSelectorDto();
        selectorInit(selector);
        const q = new MongoQueryDto();
        (q as any).selector = selector;
        return q;
    }

    it("throws 400 when invalid type field is provided", async () => {
        const query = makeQuery((s) => {
            // invalid: object type (only simple equality value allowed)
            (s as any).type = { $eq: DocType.Post } as any;
        });
        await expect(service.query(query, mockUser)).rejects.toEqual(
            new HttpException(
                "'type' field must be a simple equality value",
                HttpStatus.BAD_REQUEST,
            ),
        );
    });

    it("adds memberOf $elemMatch.$in for Group type", async () => {
        const access = { [DocType.Group]: ["g1", "g2"] } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);

        const query = makeQuery((s) => {
            (s as any).type = DocType.Group;
        });

        dbService.executeFindQuery.mockResolvedValueOnce({
            docs: [
                { _id: "g1", type: DocType.Group },
                { _id: "gX", type: DocType.Group },
            ],
        });

        const res = await service.query(query, mockUser);

        const calledWith = dbService.executeFindQuery.mock.calls[0][0];
        expect(calledWith.selector.$and).toBeDefined();
        expect(calledWith.selector.$and).toContainEqual({ type: DocType.Group });
        expect(calledWith.selector.$and).toContainEqual({
            memberOf: { $elemMatch: { $in: ["g1", "g2"] } },
        });
        expect(res.docs).toHaveLength(2);
    });

    it("adds memberOf $elemMatch.$in for Post type", async () => {
        const access = { [DocType.Post]: ["a", "b"] } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);

        const query = makeQuery((s) => {
            (s as any).type = DocType.Post;
        });

        await service.query(query, mockUser);

        const calledWith = dbService.executeFindQuery.mock.calls[0][0];
        expect(calledWith.selector.$and).toBeDefined();
        expect(calledWith.selector.$and).toContainEqual({ type: DocType.Post });
        expect(calledWith.selector.$and).toContainEqual({
            memberOf: { $elemMatch: { $in: ["a", "b"] } },
        });
    });

    it("throws 400 when no type specified", async () => {
        const access = { [DocType.Post]: ["g1"] } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValue(access);

        const query = makeQuery(() => {
            // no type provided
        });

        await expect(service.query(query, mockUser)).rejects.toEqual(
            new HttpException(
                "'type' field (string) is required in selector",
                HttpStatus.BAD_REQUEST,
            ),
        );
    });

    it("passes through $limit and $sort untouched", async () => {
        const access = { [DocType.Post]: ["a"] } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);

        const query = new MongoQueryDto();
        const selector = new MongoSelectorDto();
        (selector as any).type = DocType.Post;
        (query as any).selector = selector;
        (query as any).$limit = 5;
        (query as any).$sort = [{ createdAt: "desc" }];

        await service.query(query, mockUser);

        expect(dbService.executeFindQuery).toHaveBeenCalledWith(
            expect.objectContaining({ $limit: 5, $sort: [{ createdAt: "desc" }] }),
        );
    });

    it("accepts Content without parentType and scopes each parentType to its own view groups", async () => {
        const access = {
            [DocType.Post]: ["gp1"],
            [DocType.Tag]: ["gt1"],
            [DocType.Language]: ["lang-g1"],
        } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);
        (service as any).languages = [{ _id: "lang-eng", memberOf: ["lang-g1"] }];

        const query = makeQuery((s) => {
            (s as any).type = DocType.Content;
            // no parentType
        });

        await service.query(query, mockUser);

        const calledWith = dbService.executeFindQuery.mock.calls[0][0];
        // Per-parentType $or so a Post doc is only matched via Post groups (no cross-type leak).
        expect(calledWith.selector.$and).toContainEqual({
            $or: [
                {
                    $and: [
                        { parentType: DocType.Post },
                        { memberOf: { $elemMatch: { $in: ["gp1"] } } },
                    ],
                },
                {
                    $and: [
                        { parentType: DocType.Tag },
                        { memberOf: { $elemMatch: { $in: ["gt1"] } } },
                    ],
                },
            ],
        });
        // The single global memberOf push must NOT also run for the parentType-less path.
        const hasGlobalMemberOf = calledWith.selector.$and.some(
            (c: any) => Object.keys(c).length === 1 && c.memberOf,
        );
        expect(hasGlobalMemberOf).toBe(false);
    });

    it("drops the Tag branch when the user only has Post view access (Content, no parentType)", async () => {
        const access = {
            [DocType.Post]: ["gp1"],
            [DocType.Language]: ["lang-g1"],
        } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);
        (service as any).languages = [{ _id: "lang-eng", memberOf: ["lang-g1"] }];

        const query = makeQuery((s) => {
            (s as any).type = DocType.Content;
        });

        await service.query(query, mockUser);

        const calledWith = dbService.executeFindQuery.mock.calls[0][0];
        expect(calledWith.selector.$and).toContainEqual({
            $or: [
                {
                    $and: [
                        { parentType: DocType.Post },
                        { memberOf: { $elemMatch: { $in: ["gp1"] } } },
                    ],
                },
            ],
        });
    });

    it("intersects requested memberOf per parentType branch (Content, no parentType)", async () => {
        const access = {
            [DocType.Post]: ["gp1", "gp2"],
            [DocType.Tag]: ["gt1"],
            [DocType.Language]: ["lang-g1"],
        } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);
        (service as any).languages = [{ _id: "lang-eng", memberOf: ["lang-g1"] }];

        const query = makeQuery((s) => {
            (s as any).type = DocType.Content;
            (s as any).memberOf = { $elemMatch: { $in: ["gp1"] } }; // a Post group only
        });

        await service.query(query, mockUser);

        const calledWith = dbService.executeFindQuery.mock.calls[0][0];
        // gp1 intersects Post groups only → Tag branch (empty after intersection) is dropped.
        expect(calledWith.selector.$and).toContainEqual({
            $or: [
                {
                    $and: [
                        { parentType: DocType.Post },
                        { memberOf: { $elemMatch: { $in: ["gp1"] } } },
                    ],
                },
            ],
        });
    });

    it("throws 403 for Content without parentType when user has no Post or Tag access", async () => {
        const access = {
            [DocType.Language]: ["lang-g1"], // languages accessible, but no Post/Tag view
        } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);
        (service as any).languages = [{ _id: "lang-eng", memberOf: ["lang-g1"] }];

        const query = makeQuery((s) => {
            (s as any).type = DocType.Content;
        });

        await expect(service.query(query, mockUser)).rejects.toEqual(
            new HttpException("Forbidden", HttpStatus.FORBIDDEN),
        );
    });

    it("adds memberOf filter for Content type using parentType permissions", async () => {
        const access = {
            [DocType.Post]: ["gp1", "gp2"],
            [DocType.Language]: ["lang-g1"],
        } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);

        // Mock languages in the service
        (service as any).languages = [
            { _id: "lang-eng", memberOf: ["lang-g1"] },
            { _id: "lang-fra", memberOf: ["lang-g2"] },
        ];

        const query = new MongoQueryDto();
        const selector = new MongoSelectorDto();
        (selector as any).type = DocType.Content;
        (selector as any).parentType = DocType.Post;
        (query as any).selector = selector;

        await service.query(query, mockUser);

        const calledWith = dbService.executeFindQuery.mock.calls[0][0];
        expect(calledWith.selector.$and).toBeDefined();
        expect(calledWith.selector.$and).toContainEqual({ type: DocType.Content });
        expect(calledWith.selector.$and).toContainEqual({ parentType: DocType.Post });
        expect(calledWith.selector.$and).toContainEqual({
            memberOf: { $elemMatch: { $in: ["gp1", "gp2"] } },
        });
    });

    it("throws 403 when user has no accessible languages for Content type", async () => {
        const access = {
            [DocType.Post]: ["gp1"],
            [DocType.Language]: ["lang-g-no-match"],
        } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);

        // Mock languages - none match user's language groups
        (service as any).languages = [
            { _id: "lang-eng", memberOf: ["lang-g1"] },
            { _id: "lang-fra", memberOf: ["lang-g2"] },
        ];

        const query = makeQuery((s) => {
            (s as any).type = DocType.Content;
            (s as any).parentType = DocType.Post;
        });

        await expect(service.query(query, mockUser)).rejects.toEqual(
            new HttpException("Forbidden", HttpStatus.FORBIDDEN),
        );
    });

    it("throws 400 when multiple types are specified", async () => {
        const query = makeQuery((s) => {
            // Multiple types not allowed (using $in operator)
            (s as any).type = { $in: [DocType.Post, DocType.Content] } as any;
        });

        await expect(service.query(query, mockUser)).rejects.toEqual(
            new HttpException(
                "'type' field must be a simple equality value",
                HttpStatus.BAD_REQUEST,
            ),
        );
    });

    it("intersects provided memberOf with permitted groups", async () => {
        const access = { [DocType.Post]: ["a", "b"] } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);

        const query = new MongoQueryDto();
        const selector = new MongoSelectorDto();
        (selector as any).type = DocType.Post;
        // user-provided memberOf includes one permitted (b) and one not permitted (c)
        (selector as any).memberOf = { $in: ["b", "c"] } as any;
        (selector as any).status = "published";
        (query as any).selector = selector;

        await service.query(query, mockUser);

        expect(dbService.executeFindQuery).toHaveBeenCalledTimes(1);
        const calledWith = dbService.executeFindQuery.mock.calls[0][0];
        const sel = calledWith.selector;
        expect(sel.$and).toBeDefined();
        expect(sel.$and).toContainEqual({ type: DocType.Post });
        expect(sel.$and).toContainEqual({
            memberOf: { $elemMatch: { $in: ["b"] } }, // intersection of ["b","c"] with ["a","b"]
        });
        expect(sel.$and).toContainEqual({ status: "published" });
    });

    it("intersects provided memberOf for Content type", async () => {
        const access = {
            [DocType.Post]: ["p1", "p2"],
            [DocType.Language]: ["lang-g1"],
        } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);

        // Mock languages
        (service as any).languages = [{ _id: "lang-eng", memberOf: ["lang-g1"] }];

        const query = new MongoQueryDto();
        const selector = new MongoSelectorDto();
        (selector as any).type = DocType.Content;
        (selector as any).parentType = DocType.Post;
        (selector as any).memberOf = { $in: ["p1", "x"] } as any; // only p1 intersects with Post groups
        (query as any).selector = selector;

        await service.query(query, mockUser);

        expect(dbService.executeFindQuery).toHaveBeenCalledTimes(1);
        const calledWith = dbService.executeFindQuery.mock.calls[0][0];
        const sel = calledWith.selector;
        expect(sel.$and).toBeDefined();
        expect(sel.$and).toContainEqual({ type: DocType.Content });
        expect(sel.$and).toContainEqual({
            memberOf: { $elemMatch: { $in: ["p1"] } }, // intersection of ["p1", "x"] with ["p1", "p2"]
        });
    });

    it("preserves sibling fields when memberOf is in a multi-field $and condition", async () => {
        const access = { [DocType.Post]: ["a", "b"] } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);

        const query = new MongoQueryDto();
        const selector = new MongoSelectorDto();
        // Provide a pre-existing $and where memberOf shares a condition with status
        (selector as any).$and = [
            { type: DocType.Post },
            { memberOf: { $in: ["a", "c"] }, status: "published" },
        ];
        (query as any).selector = selector;

        await service.query(query, mockUser);

        const calledWith = dbService.executeFindQuery.mock.calls[0][0];
        const sel = calledWith.selector;
        expect(sel.$and).toBeDefined();
        expect(sel.$and).toContainEqual({ type: DocType.Post });
        // status must survive memberOf removal
        expect(sel.$and).toContainEqual({ status: "published" });
        // The service should have replaced memberOf with a permission-filtered version
        expect(sel.$and).toContainEqual({
            memberOf: { $elemMatch: { $in: ["a"] } }, // intersection of ["a","c"] with ["a","b"]
        });
    });

    it("throws 403 Forbidden when user has no access to requested types/groups", async () => {
        const access = { [DocType.Post]: [] } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);

        const query = makeQuery((s) => {
            (s as any).type = DocType.Post;
        });

        await expect(service.query(query, mockUser)).rejects.toEqual(
            new HttpException("Forbidden", HttpStatus.FORBIDDEN),
        );
    });

    it("supports top-level $or by wrapping in $and", async () => {
        const access = { [DocType.Post]: ["a", "b"] } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);

        const query = new MongoQueryDto();
        const selector = new MongoSelectorDto();
        (selector as any).type = DocType.Post;
        (selector as any).$or = [{ status: "published" }, { language: "en" }];
        (query as any).selector = selector;

        await service.query(query, mockUser);

        const calledWith = dbService.executeFindQuery.mock.calls[0][0];
        expect(calledWith.selector.$and).toBeDefined();
        expect(calledWith.selector.$and).toContainEqual({ type: DocType.Post });
        expect(calledWith.selector.$and).toContainEqual({
            $or: [{ status: "published" }, { language: "en" }],
        });
    });

    it("adds publishing filters for Content type when cms flag is not set", async () => {
        const access = {
            [DocType.Post]: ["p1"],
            [DocType.Language]: ["lang-g1"],
        } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);

        // Mock languages
        (service as any).languages = [{ _id: "lang-eng", memberOf: ["lang-g1"] }];

        const query = new MongoQueryDto();
        const selector = new MongoSelectorDto();
        (selector as any).type = DocType.Content;
        (selector as any).parentType = DocType.Post;
        (query as any).selector = selector;
        (query as any).cms = false;

        await service.query(query, mockUser);

        const calledWith = dbService.executeFindQuery.mock.calls[0][0];
        const sel = calledWith.selector;

        // Check that $and array contains publishing filters plus type, parentType, and memberOf
        expect(sel.$and).toBeDefined();
        expect(Array.isArray(sel.$and)).toBe(true);
        // Should have: type, parentType, expiryDate filter, status, language, memberOf
        expect(sel.$and.length).toBe(6);

        // Check for expiry date filter
        expect(sel.$and).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    $or: expect.arrayContaining([
                        { expiryDate: { $exists: false } },
                        { expiryDate: expect.objectContaining({ $gt: expect.any(Number) }) },
                    ]),
                }),
            ]),
        );

        // Check for other filters
        expect(sel.$and).toContainEqual({ status: PublishStatus.Published });
        expect(sel.$and).toContainEqual({ language: { $in: ["lang-eng"] } });
    });

    it("omits expiry filter for Content type when includeExpired is true (update sync)", async () => {
        const access = {
            [DocType.Post]: ["p1"],
            [DocType.Language]: ["lang-g1"],
        } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);

        (service as any).languages = [{ _id: "lang-eng", memberOf: ["lang-g1"] }];

        const query = new MongoQueryDto();
        const selector = new MongoSelectorDto();
        (selector as any).type = DocType.Content;
        (selector as any).parentType = DocType.Post;
        (query as any).selector = selector;
        (query as any).cms = false;
        (query as any).includeExpired = true;

        await service.query(query, mockUser);

        const calledWith = dbService.executeFindQuery.mock.calls[0][0];
        const sel = calledWith.selector;

        // Should have: type, parentType, status, language, memberOf (no expiry filter)
        expect(sel.$and.length).toBe(5);

        // Expiry date filter must NOT be present
        const hasExpiryFilter = sel.$and.some(
            (c: any) => c.$or && c.$or.some((o: any) => o.expiryDate !== undefined),
        );
        expect(hasExpiryFilter).toBe(false);

        // Status and language filters must still be present
        expect(sel.$and).toContainEqual({ status: PublishStatus.Published });
        expect(sel.$and).toContainEqual({ language: { $in: ["lang-eng"] } });
    });

    it("requires docType for DeleteCmd documents", async () => {
        const query = makeQuery((s) => {
            (s as any).type = DocType.DeleteCmd;
            // missing docType
        });

        // Should throw error because docType is required for permission checks
        await expect(service.query(query, mockUser)).rejects.toThrow();
    });

    it("checks permissions against docType for DeleteCmd", async () => {
        const access = {
            [DocType.Post]: ["gp1", "gp2"],
        } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);

        const query = new MongoQueryDto();
        const selector = new MongoSelectorDto();
        (selector as any).type = DocType.DeleteCmd;
        (selector as any).docType = DocType.Post;
        (query as any).selector = selector;

        await service.query(query, mockUser);

        // Verify that accessMapToGroups was called with the docType (Post), not DeleteCmd
        expect(permissions.PermissionSystem.accessMapToGroups).toHaveBeenCalledWith(
            expect.any(Map),
            expect.any(String),
            expect.arrayContaining([DocType.Post]),
        );

        // Verify the query was executed with proper memberOf filter in $and
        const calledWith = dbService.executeFindQuery.mock.calls[0][0];
        expect(calledWith.selector.$and).toBeDefined();
        expect(calledWith.selector.$and).toContainEqual({ type: DocType.DeleteCmd });
        expect(calledWith.selector.$and).toContainEqual({ docType: DocType.Post });
        expect(calledWith.selector.$and).toContainEqual({
            memberOf: { $elemMatch: { $in: ["gp1", "gp2"] } },
        });
    });

    it("throws 403 when user has no access to docType groups for DeleteCmd", async () => {
        const access = {
            [DocType.Post]: [], // No access to Post groups
        } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);

        const query = makeQuery((s) => {
            (s as any).type = DocType.DeleteCmd;
            (s as any).docType = DocType.Post;
        });

        await expect(service.query(query, mockUser)).rejects.toEqual(
            new HttpException("Forbidden", HttpStatus.FORBIDDEN),
        );
    });

    it("combines Post and Tag view groups for DeleteCmd with Content docType", async () => {
        const access = {
            [DocType.Post]: ["post-g1", "post-g2"],
            [DocType.Tag]: ["tag-g1", "tag-g2"],
        } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);

        const query = new MongoQueryDto();
        const selector = new MongoSelectorDto();
        (selector as any).type = DocType.DeleteCmd;
        (selector as any).docType = DocType.Content;
        (query as any).selector = selector;

        await service.query(query, mockUser);

        // Verify that accessMapToGroups was called with both Post and Tag types
        expect(permissions.PermissionSystem.accessMapToGroups).toHaveBeenCalledWith(
            expect.any(Map),
            expect.any(String),
            expect.arrayContaining([DocType.Post, DocType.Tag]),
        );

        // Verify the query was executed with combined memberOf filter in $and
        const calledWith = dbService.executeFindQuery.mock.calls[0][0];
        const memberOfCondition = calledWith.selector.$and.find(
            (c: any) => c.memberOf !== undefined,
        );
        const memberOfGroups = memberOfCondition.memberOf.$elemMatch.$in;

        // Should contain all groups from both Post and Tag
        expect(memberOfGroups).toHaveLength(4);
        expect(memberOfGroups).toEqual(
            expect.arrayContaining(["post-g1", "post-g2", "tag-g1", "tag-g2"]),
        );
    });

    it("deduplicates groups when combining Post and Tag view groups for DeleteCmd Content", async () => {
        const access = {
            [DocType.Post]: ["shared-g1", "post-g2"],
            [DocType.Tag]: ["shared-g1", "tag-g3"], // shared-g1 appears in both
        } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);

        const query = new MongoQueryDto();
        const selector = new MongoSelectorDto();
        (selector as any).type = DocType.DeleteCmd;
        (selector as any).docType = DocType.Content;
        (query as any).selector = selector;

        await service.query(query, mockUser);

        // Verify the query was executed with deduplicated memberOf filter in $and
        const calledWith = dbService.executeFindQuery.mock.calls[0][0];
        const memberOfCondition = calledWith.selector.$and.find(
            (c: any) => c.memberOf !== undefined,
        );
        const memberOfGroups = memberOfCondition.memberOf.$elemMatch.$in;

        // Should contain unique groups only (3 unique groups from 4 total)
        expect(memberOfGroups).toHaveLength(3);
        expect(memberOfGroups).toEqual(expect.arrayContaining(["shared-g1", "post-g2", "tag-g3"]));
    });

    it("handles languageUpdate event to add/update languages", async () => {
        // Get the languageUpdate callback registered in constructor
        const onCall = dbService.on.mock.calls.find((c) => c[0] === "languageUpdate");
        expect(onCall).toBeDefined();
        const languageUpdateHandler = onCall[1];

        // Add a language
        languageUpdateHandler({ _id: "lang-test", type: DocType.Language, memberOf: ["g1"] });
        expect((service as any).languages).toContainEqual(
            expect.objectContaining({ _id: "lang-test" }),
        );

        // Update an existing language
        languageUpdateHandler({
            _id: "lang-test",
            type: DocType.Language,
            memberOf: ["g1", "g2"],
        });
        const updated = (service as any).languages.find((l) => l._id === "lang-test");
        expect(updated.memberOf).toEqual(["g1", "g2"]);

        // Delete a language via DeleteCmd
        languageUpdateHandler({ _id: "lang-test", type: DocType.DeleteCmd });
        expect((service as any).languages.find((l) => l._id === "lang-test")).toBeUndefined();
    });

    it("extracts memberOf from $elemMatch.$in format", async () => {
        const access = { [DocType.Post]: ["a", "b"] } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);

        const query = new MongoQueryDto();
        const selector = new MongoSelectorDto();
        (selector as any).$and = [
            { type: DocType.Post },
            { memberOf: { $elemMatch: { $in: ["a", "c"] } } },
        ];
        (query as any).selector = selector;

        await service.query(query, mockUser);

        const calledWith = dbService.executeFindQuery.mock.calls[0][0];
        const memberOfCondition = calledWith.selector.$and.find((c: any) => c.memberOf);
        expect(memberOfCondition.memberOf.$elemMatch.$in).toEqual(["a"]);
    });

    it("throws 400 for invalid memberOf format", async () => {
        const access = { [DocType.Post]: ["a"] } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);

        const query = new MongoQueryDto();
        const selector = new MongoSelectorDto();
        (selector as any).$and = [
            { type: DocType.Post },
            { memberOf: { $gt: 5 } }, // Invalid format
        ];
        (query as any).selector = selector;

        await expect(service.query(query, mockUser)).rejects.toThrow("Invalid memberOf field");
    });

    it("skips publishing filters for Content type when cms flag is true", async () => {
        const access = {
            [DocType.Post]: ["p1"],
            [DocType.Language]: ["lang-g1"],
        } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);

        (service as any).languages = [{ _id: "lang-eng", memberOf: ["lang-g1"] }];

        const query = new MongoQueryDto();
        const selector = new MongoSelectorDto();
        (selector as any).type = DocType.Content;
        (selector as any).parentType = DocType.Post;
        (query as any).selector = selector;
        (query as any).cms = true;

        await service.query(query, mockUser);

        const calledWith = dbService.executeFindQuery.mock.calls[0][0];
        const sel = calledWith.selector;

        // Should NOT contain publishing filters
        expect(sel.$and).not.toContainEqual(
            expect.objectContaining({ status: PublishStatus.Published }),
        );
    });

    it("extracts memberOf from plain string", async () => {
        const access = { [DocType.Post]: ["my-group", "b"] } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);

        const query = new MongoQueryDto();
        const selector = new MongoSelectorDto();
        (selector as any).$and = [{ type: DocType.Post }, { memberOf: "my-group" }];
        (query as any).selector = selector;

        await service.query(query, mockUser);

        const calledWith = dbService.executeFindQuery.mock.calls[0][0];
        const memberOfCondition = calledWith.selector.$and.find((c: any) => c.memberOf);
        expect(memberOfCondition.memberOf.$elemMatch.$in).toEqual(["my-group"]);
    });

    it("throws 403 when user has no Post or Tag access for DeleteCmd Content", async () => {
        const access = {
            [DocType.Post]: [],
            [DocType.Tag]: [],
        } as any;
        (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(access);

        const query = makeQuery((s) => {
            (s as any).type = DocType.DeleteCmd;
            (s as any).docType = DocType.Content;
        });

        await expect(service.query(query, mockUser)).rejects.toEqual(
            new HttpException("Forbidden", HttpStatus.FORBIDDEN),
        );
    });

    describe("use_index forwarding (client decides the index, API just forwards)", () => {
        it("forwards a caller-supplied use_index to executeFindQuery verbatim", async () => {
            const access = { [DocType.Post]: ["g1"] } as any;
            (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(
                access,
            );

            const query = makeQuery((s) => {
                (s as any).type = DocType.Post;
            });
            (query as any).use_index = "some-custom-index";

            await service.query(query, mockUser);

            const calledWith = dbService.executeFindQuery.mock.calls[0][0];
            expect(calledWith.use_index).toBe("some-custom-index");
        });

        it("leaves use_index undefined when the caller omits it (CouchDB auto-picks)", async () => {
            const access = { [DocType.Post]: ["g1"] } as any;
            (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(
                access,
            );

            const query = makeQuery((s) => {
                (s as any).type = DocType.Post;
            });

            await service.query(query, mockUser);

            const calledWith = dbService.executeFindQuery.mock.calls[0][0];
            expect(calledWith.use_index).toBeUndefined();
        });
    });

    describe("language cache clearing on DB disconnect", () => {
        it("clears the languages cache on disconnect and refetches on reconnect", async () => {
            const { EventEmitter } = await import("node:events");
            const emitter = new EventEmitter();

            const executeFindQuery = jest
                .fn()
                .mockResolvedValueOnce({
                    docs: [{ _id: "lang-eng", type: DocType.Language, languageCode: "eng" }],
                })
                .mockResolvedValueOnce({
                    docs: [
                        { _id: "lang-eng", type: DocType.Language, languageCode: "eng" },
                        { _id: "lang-fra", type: DocType.Language, languageCode: "fra" },
                    ],
                });

            const dbMock: any = Object.assign(emitter, { executeFindQuery });

            const moduleRef = await Test.createTestingModule({
                providers: [
                    QueryService,
                    { provide: DbService, useValue: dbMock },
                    { provide: WINSTON_MODULE_PROVIDER, useValue: logger },
                ],
            }).compile();

            const qs: any = moduleRef.get(QueryService);

            // Let the constructor's initial load resolve.
            await new Promise((r) => setImmediate(r));
            expect(qs.languages).toHaveLength(1);
            expect(qs.languages[0]._id).toBe("lang-eng");

            // Disconnect should drop the cache.
            emitter.emit("disconnect");
            expect(qs.languages).toEqual([]);

            // Reconnect should rehydrate from DB.
            emitter.emit("reconnect");
            await new Promise((r) => setImmediate(r));
            expect(qs.languages).toHaveLength(2);
            expect(qs.languages.map((l: any) => l._id).sort()).toEqual(["lang-eng", "lang-fra"]);
        });
    });

    describe("CmsView permission gating (#160)", () => {
        it("uses View permission for non-cms (app) requests", async () => {
            const access = { [DocType.Post]: ["a"] } as any;
            (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(
                access,
            );

            const query = makeQuery((s) => {
                (s as any).type = DocType.Post;
            });
            await service.query(query, mockUser);

            expect(permissions.PermissionSystem.accessMapToGroups).toHaveBeenCalledWith(
                mockUser.accessMap,
                AclPermission.View,
                expect.any(Array),
            );
        });

        it("uses CmsView permission for cms:true requests", async () => {
            const access = { [DocType.Post]: ["a"] } as any;
            (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(
                access,
            );

            const query = makeQuery((s) => {
                (s as any).type = DocType.Post;
            });
            (query as any).cms = true;
            await service.query(query, mockUser);

            expect(permissions.PermissionSystem.accessMapToGroups).toHaveBeenCalledWith(
                mockUser.accessMap,
                AclPermission.CmsView,
                expect.any(Array),
            );
        });

        it("strips the expired Content body for non-cms (includeExpired) responses", async () => {
            const access = {
                [DocType.Post]: ["gp1"],
                [DocType.Language]: ["lang-g1"],
            } as any;
            (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(
                access,
            );
            (service as any).languages = [{ _id: "lang-eng", memberOf: ["lang-g1"] }];

            const query = makeQuery((s) => {
                (s as any).type = DocType.Content;
                (s as any).parentType = DocType.Post;
            });
            (query as any).includeExpired = true; // app update-sync path that returns expired docs

            const expiredDoc = {
                _id: "c1",
                type: DocType.Content,
                status: PublishStatus.Published,
                expiryDate: 1, // far in the past → expired
                updatedTimeUtc: 5,
                memberOf: ["gp1"],
                language: "lang-eng",
                title: "secret title",
                text: "<p>secret body</p>",
                fts: ["sec:1"],
            };
            dbService.executeFindQuery.mockResolvedValueOnce({ docs: [expiredDoc] });

            const res = await service.query(query, mockUser);

            expect(res.docs[0]._id).toBe("c1");
            expect(res.docs[0].expiryDate).toBe(1);
            expect(res.docs[0]).not.toHaveProperty("title");
            expect(res.docs[0]).not.toHaveProperty("text");
            expect(res.docs[0]).not.toHaveProperty("fts");
        });

        it("does NOT strip expired Content for cms:true responses", async () => {
            const access = {
                [DocType.Post]: ["gp1"],
                [DocType.Language]: ["lang-g1"],
            } as any;
            (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValueOnce(
                access,
            );
            (service as any).languages = [{ _id: "lang-eng", memberOf: ["lang-g1"] }];

            const query = makeQuery((s) => {
                (s as any).type = DocType.Content;
                (s as any).parentType = DocType.Post;
            });
            (query as any).cms = true;

            const expiredDoc = {
                _id: "c1",
                type: DocType.Content,
                status: PublishStatus.Published,
                expiryDate: 1,
                memberOf: ["gp1"],
                language: "lang-eng",
                title: "secret title",
            };
            dbService.executeFindQuery.mockResolvedValueOnce({ docs: [expiredDoc] });

            const res = await service.query(query, mockUser);

            expect(res.docs[0]).toHaveProperty("title", "secret title");
        });
    });

    // Internal doc types must never be bulk-extractable via /query; the gate sits
    // after selector expansion so nesting can't evade it.
    describe("internal doc-type gate", () => {
        it("rejects type: sidecar with 403", async () => {
            const query = makeQuery((s) => {
                (s as any).type = DocType.Sidecar;
            });

            await expect(service.query(query, mockUser)).rejects.toEqual(
                new HttpException("Forbidden", HttpStatus.FORBIDDEN),
            );
        });

        it("rejects type: deleteCmd with docType: sidecar with 403 (enumeration prevention)", async () => {
            const query = makeQuery((s) => {
                (s as any).type = DocType.DeleteCmd;
                (s as any).docType = DocType.Sidecar;
            });

            await expect(service.query(query, mockUser)).rejects.toEqual(
                new HttpException("Forbidden", HttpStatus.FORBIDDEN),
            );
        });

        it("rejects a nested $and-wrapped type: sidecar with 403 (post-expansion placement)", async () => {
            const query = makeQuery((s) => {
                (s as any).$and = [{ type: DocType.Sidecar }];
            });

            await expect(service.query(query, mockUser)).rejects.toEqual(
                new HttpException("Forbidden", HttpStatus.FORBIDDEN),
            );
        });
    });

    describe("_id list fan-out", () => {
        beforeEach(() => {
            const access = {
                [DocType.Post]: ["gp1"],
                [DocType.Tag]: ["gt1"],
                [DocType.Language]: ["lang-g1"],
            } as any;
            (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValue(access);
            (service as any).languages = [{ _id: "lang-eng", memberOf: ["lang-g1"] }];
        });

        it("splits `_id: { $in }` into one equality query per id", async () => {
            dbService.executeFindQuery.mockImplementation(async (q: any) => {
                const eq = q.selector.$and.find((c: any) => c._id?.$eq)?._id.$eq;
                return { docs: [{ _id: eq, type: DocType.Content, updatedTimeUtc: 1 }] };
            });

            const query = makeQuery((s) => {
                (s as any).type = DocType.Content;
                (s as any).parentType = DocType.Post;
                (s as any)._id = { $in: ["a", "b", "c"] };
            });

            const res = await service.query(query, mockUser);

            expect(dbService.executeFindQuery).toHaveBeenCalledTimes(3);
            for (const call of dbService.executeFindQuery.mock.calls) {
                const idClause = call[0].selector.$and.find((c: any) => c._id);
                expect(idClause._id).toHaveProperty("$eq");
                expect(idClause._id.$in).toBeUndefined();
            }
            expect(res.docs.map((d: any) => d._id).sort()).toEqual(["a", "b", "c"]);
        });

        it("dedupes ids and re-applies the original limit to the merged set", async () => {
            dbService.executeFindQuery.mockImplementation(async (q: any) => {
                const eq = q.selector.$and.find((c: any) => c._id?.$eq)?._id.$eq;
                return { docs: [{ _id: eq, type: DocType.Content, updatedTimeUtc: 1 }] };
            });

            const query = makeQuery((s) => {
                (s as any).type = DocType.Content;
                (s as any).parentType = DocType.Post;
                (s as any)._id = { $in: ["a", "a", "b", "c"] };
            });
            query.limit = 2;

            const res = await service.query(query, mockUser);

            expect(dbService.executeFindQuery).toHaveBeenCalledTimes(3);
            expect(res.docs).toHaveLength(2);
        });

        it("does not fan out a normal (non id-list) content query", async () => {
            const query = makeQuery((s) => {
                (s as any).type = DocType.Content;
                (s as any).parentType = DocType.Post;
            });

            await service.query(query, mockUser);

            expect(dbService.executeFindQuery).toHaveBeenCalledTimes(1);
        });
    });

    describe("parentId list fan-out", () => {
        beforeEach(() => {
            const access = {
                [DocType.Post]: ["gp1"],
                [DocType.Tag]: ["gt1"],
                [DocType.Language]: ["lang-g1"],
            } as any;
            (permissions.PermissionSystem.accessMapToGroups as jest.Mock).mockReturnValue(access);
            (service as any).languages = [{ _id: "lang-eng", memberOf: ["lang-g1"] }];
            dbService.executeFindQuery.mockImplementation(async (q: any) => {
                const parent = q.selector.$and.find((c: any) => typeof c.parentId === "string");
                const n = Number(parent?.parentId.slice(1) ?? 0);
                return { docs: [{ _id: `c${n}`, publishDate: n, updatedTimeUtc: 1 }] };
            });
        });

        const parentQuery = (parents: string[], sort?: any) => {
            const query = makeQuery((s) => {
                (s as any).type = DocType.Content;
                (s as any).parentId = { $in: parents };
            });
            query.limit = 2;
            if (sort) query.sort = sort;
            (query as any).use_index = "content-publishDate-index";
            return query;
        };

        it("seeks each parent with the permission, status and language filters", async () => {
            const res = await service.query(
                parentQuery(["p1", "p2", "p3"], [{ publishDate: "desc" }]),
                mockUser,
            );

            expect(dbService.executeFindQuery).toHaveBeenCalledTimes(3);
            for (const [sub] of dbService.executeFindQuery.mock.calls as any[]) {
                expect(sub.use_index).toBe("content-parentId-publishDate-index");
                expect(sub.selector.$and).toContainEqual({ status: "published" });
                expect(sub.selector.$and).toContainEqual({ language: { $in: ["lang-eng"] } });
                expect(sub.selector.$and.some((c: any) => c.$or)).toBe(true); // permission
            }
            expect(res.docs.map((d: any) => d._id)).toEqual(["c3", "c2"]);
        });

        it("runs the single query for any sort other than publishDate", async () => {
            await service.query(parentQuery(["p1", "p2"], [{ title: "asc" }]), mockUser);
            expect(dbService.executeFindQuery).toHaveBeenCalledTimes(1);
        });

        it("runs the single query for an unsorted CMS query, so undated drafts are kept", async () => {
            const query = parentQuery(["p1", "p2"]);
            query.cms = true;
            await service.query(query, mockUser);
            expect(dbService.executeFindQuery).toHaveBeenCalledTimes(1);
        });

        it("fans out a CMS query sorted by publishDate", async () => {
            const query = parentQuery(["p1", "p2"], [{ publishDate: "desc" }]);
            query.cms = true;
            await service.query(query, mockUser);
            expect(dbService.executeFindQuery).toHaveBeenCalledTimes(2);
        });

        it("runs the single query above the fan-out cap", async () => {
            const parents = Array.from({ length: MAX_PARENT_FANOUT + 1 }, (_, i) => `p${i}`);
            await service.query(parentQuery(parents), mockUser);
            expect(dbService.executeFindQuery).toHaveBeenCalledTimes(1);
        });

        it("splits by _id, never by parent, when a query has both lists", async () => {
            const withIds = (ids: string[]) => {
                const query = parentQuery(["p1", "p2", "p3"], [{ publishDate: "desc" }]);
                (query.selector as any)._id = { $in: ids };
                return query;
            };
            await service.query(withIds(["c1", "c2"]), mockUser);

            expect(dbService.executeFindQuery).toHaveBeenCalledTimes(2);
            for (const [sub] of dbService.executeFindQuery.mock.calls as any[]) {
                expect(sub.selector.$and.some((c: any) => c._id?.$eq)).toBe(true);
                expect(sub.selector.$and).toContainEqual({ parentId: { $in: ["p1", "p2", "p3"] } });
            }

            // Too many ids for the _id split: one query, as before, not a parent split.
            dbService.executeFindQuery.mockClear();
            const ids = Array.from({ length: MAX_ID_FANOUT + 1 }, (_, i) => `c${i}`);
            await service.query(withIds(ids), mockUser);
            expect(dbService.executeFindQuery).toHaveBeenCalledTimes(1);
        });

        it("never splits a parent list for a type other than content", async () => {
            const query = makeQuery((s) => {
                (s as any).type = DocType.Post;
                (s as any).parentId = { $in: ["p1", "p2"] };
            });
            query.limit = 2;
            query.sort = [{ publishDate: "desc" }];
            await service.query(query, mockUser);
            expect(dbService.executeFindQuery).toHaveBeenCalledTimes(1);
        });

        it("keeps an operator beside the parent list by running the single query", async () => {
            const query = makeQuery((s) => {
                (s as any).type = DocType.Content;
                (s as any).parentId = { $in: ["p1", "p2"], $ne: "p1" };
            });
            query.limit = 2;
            query.sort = [{ publishDate: "desc" }];
            await service.query(query, mockUser);

            expect(dbService.executeFindQuery).toHaveBeenCalledTimes(1);
            expect(dbService.executeFindQuery.mock.calls[0][0].selector.$and).toContainEqual({
                parentId: { $in: ["p1", "p2"], $ne: "p1" },
            });
        });
    });
});
