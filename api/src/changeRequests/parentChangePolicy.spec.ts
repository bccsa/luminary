import "reflect-metadata";
import { validateChangeRequestAccess } from "./validateChangeRequestAccess";
import { PermissionSystem } from "../permissions/permissions.service";
import { DocType } from "../enums";

describe("translation identity policy (no database)", () => {
    const original = {
        _id: "translation",
        type: DocType.Content,
        parentId: "post-old",
        language: "fr",
        status: "draft",
    };
    let db: any;
    beforeEach(() => {
        jest.spyOn(PermissionSystem, "verifyAccess").mockReturnValue(true);
        db = {
            getDoc: jest.fn(async (id) => ({
                docs: [
                    id === "translation"
                        ? original
                        : { _id: id, type: DocType.Post, memberOf: ["g1"], linkDates: false },
                ],
            })),
            getDocs: jest.fn().mockResolvedValue({
                docs: [{ _id: "fr", type: DocType.Language, memberOf: ["g1"] }],
            }),
        };
    });
    afterEach(() => jest.restoreAllMocks());

    it("rejects an ordinary request that changes parentId", async () => {
        const result = await validateChangeRequestAccess(
            { doc: { ...original, parentId: "post-new" } },
            ["g1"],
            db,
        );
        expect(result.validated).toBe(false);
        expect(result.error).toContain("propose_article_regrouping");
    });

    it("allows only the server-controlled regrouping path to validate the destination", async () => {
        const result = await validateChangeRequestAccess(
            { doc: { ...original, parentId: "post-new" } },
            ["g1"],
            db,
            { allowParentChange: true },
        );
        expect(result.validated).toBe(true);
        expect(db.getDoc).toHaveBeenCalledWith("post-new");
    });

    it("never permits changing the language of an existing translation", async () => {
        const result = await validateChangeRequestAccess(
            { doc: { ...original, language: "en" } },
            ["g1"],
            db,
            { allowParentChange: true },
        );
        expect(result.validated).toBe(false);
        expect(result.error).toContain("language");
    });

    it("checks the language document when creating a new translation", async () => {
        db.getDoc.mockImplementation(async (id: string) => ({
            docs:
                id === "new-translation"
                    ? []
                    : [{ _id: id, type: DocType.Post, memberOf: ["g1"], linkDates: false }],
        }));
        db.getDocs.mockResolvedValue({ docs: [] });

        const result = await validateChangeRequestAccess(
            { doc: { ...original, _id: "new-translation", language: "missing-language" } },
            ["g1"],
            db,
        );

        expect(result.validated).toBe(false);
        expect(result.error).toBe("Language document not found");
        expect(db.getDocs).toHaveBeenCalledWith(["missing-language"], [DocType.Language]);
    });
});
