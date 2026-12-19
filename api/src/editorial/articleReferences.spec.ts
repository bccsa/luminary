import { readFileSync } from "fs";
import { join } from "path";
import { articleReferences } from "./articleReferences";

describe("editorial reference views", () => {
    const reference = JSON.parse(
        readFileSync(join(__dirname, "../db/designDocs/editorial-references.json"), "utf8"),
    ).views["editorial-references"].map;
    const children = JSON.parse(
        readFileSync(join(__dirname, "../db/designDocs/editorial-children.json"), "utf8"),
    ).views["editorial-children"].map;
    const run = (map: string, doc: any) => {
        const rows: any[] = [];
        new Function("doc", "emit", `return (${map})(doc)`)(doc, (key, value) =>
            rows.push({ key, value }),
        );
        return rows;
    };

    it("keeps write coordination aligned with the index's supported relationship and HTML references", () => {
        const docs = [
            {
                type: "content",
                parentId: "post-source",
                text: '<p><a href="/post-source">Link</a><a href="/content/12345678-1234-4234-9234-123456789abc">Other</a></p>',
            },
            {
                type: "post",
                tags: ["tag-topic"],
                relatedPosts: ["post-source"],
                references: ["post-other"],
            },
            {
                type: "tag",
                relatedContent: ["translation-fr"],
                postId: "post-source",
                contentId: "translation-fr",
            },
        ];
        for (const doc of docs)
            expect(
                run(reference, doc)
                    .map((row) => row.key)
                    .sort(),
            ).toEqual(articleReferences(doc).sort());
    });

    it("excludes private payloads, proposal history and derived tag caches", () => {
        for (const type of ["sidecar", "crypto", "editorialProposal", "change", "deleteCmd"])
            expect(run(reference, { type, parentId: "post-source" })).toEqual([]);
        expect(run(reference, { type: "tag", taggedDocs: ["post-source"] })).toEqual([]);
        const historical = { type: "content", previousParentIds: ["post-source"] };
        expect(run(reference, historical)).toEqual([]);
        expect(articleReferences(historical)).toEqual([]);
    });

    it("projects bounded child metadata without article bodies", () => {
        const rows = run(children, {
            _id: "content-fr",
            _rev: "2-rev",
            type: "content",
            parentId: "post-source",
            language: "fr",
            title: "x".repeat(1000),
            text: "sensitive full body",
            status: "draft",
        });
        expect(rows[0].key).toBe("post-source");
        expect(rows[0].value.title.length).toBe(500);
        expect(rows[0].value.text).toBeUndefined();
        expect(run(children, { type: "content", parentId: "post-source", deleteReq: 1 })).toEqual(
            [],
        );
    });
});
