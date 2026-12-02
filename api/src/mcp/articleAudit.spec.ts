import { DocType, PublishStatus } from "../enums";
import {
    articleProfile,
    compareArticleProfiles,
    matchEvidence,
    publicArticleProfile,
} from "./articleAudit";

const translation = (text: string, extra: Record<string, unknown> = {}) => ({
    _id: "english",
    type: DocType.Content,
    language: "lang-eng",
    status: PublishStatus.Draft,
    title: "English title",
    text,
    ...extra,
});

describe("article audit evidence", () => {
    it("compares structure independently of translated titles and wording without mutating documents", () => {
        const english = translation(
            "<h2>Introduction</h2><p>Hello <strong>world</strong>.</p><ul><li>A</li></ul>",
        );
        const french = translation(
            "<h2>Introduction</h2><p>Bonjour <b>le monde</b>.</p><ul><li>B</li></ul>",
            { _id: "french", title: "Titre français", language: "lang-fra" },
        );
        const before = structuredClone([english, french]);
        expect(compareArticleProfiles(articleProfile(english), articleProfile(french))).toEqual([]);
        expect([english, french]).toEqual(before);
    });

    it("reports section, formatting, length and localised media differences as observations", () => {
        const reference = articleProfile(
            translation(`<h2>Title</h2><p>${"Long text ".repeat(100)}</p><ul><li>One</li></ul>`, {
                audio: "audio-id",
            }),
        );
        const other = articleProfile(
            translation("<h3>Autre</h3><p><em>Court</em></p>", { _id: "french" }),
        );
        expect(compareArticleProfiles(reference, other).map((finding) => finding.code)).toEqual(
            expect.arrayContaining([
                "heading_structure_differs",
                "block_structure_differs",
                "formatting_differs",
                "text_length_differs",
                "localised_media_differs",
            ]),
        );
    });

    it("ignores scripts, comments, and encoded tags as structural HTML", () => {
        const profile = articleProfile(
            translation(
                "<script><h1>secret</h1></script><!-- <h1>comment</h1> --><p>&lt;h1&gt;literal&lt;/h1&gt;</p>",
            ),
        );
        expect(profile.headingCount).toBe(0);
        expect(profile.preview).not.toContain("secret");
        expect(profile.preview).not.toContain("comment");
        expect(profile.blocks.p).toBe(1);
    });

    it("analyzes the entire long body while bounding previews and heading excerpts", () => {
        const prefix = Array.from(
            { length: 45 },
            (_, index) => `<h2>Section ${index}</h2><p>${"body ".repeat(500)}</p>`,
        ).join("");
        const reference = articleProfile(translation(prefix));
        const other = articleProfile(translation(prefix + "<h3>Extra section at the end</h3>"));
        expect(reference.headings).toHaveLength(40);
        expect(reference.headingsTruncated).toBe(true);
        expect(reference.headingCount).toBe(45);
        expect(reference.preview.length).toBeLessThanOrEqual(900);
        expect(
            compareArticleProfiles(reference, other).some(
                (finding) => finding.code === "heading_structure_differs",
            ),
        ).toBe(true);
    });

    it("keeps full link targets and heading signatures out of the public profile", () => {
        const profile = articleProfile(
            translation(
                '<h2>Title</h2><a href="https://example.test/resource?key=private">Reference</a>',
            ),
        );
        expect(publicArticleProfile(profile)).toMatchObject({ linkCount: 1 });
        expect(publicArticleProfile(profile)).not.toHaveProperty("links");
        expect(publicArticleProfile(profile)).not.toHaveProperty("headingLevels");
    });

    it("ranks independent shared references above generic structure without claiming semantic confidence", () => {
        const source = articleProfile(
            translation(
                '<h2>Titre</h2><p>Texte français</p><a href="https://example.test/article">Lien</a>',
            ),
        );
        const target = articleProfile(
            translation(
                '<h2>Title</h2><p>English text</p><a href="https://example.test/article">Link</a>',
            ),
        );
        const generic = matchEvidence(source, target, {}, {});
        const specific = matchEvidence(
            source,
            target,
            { tags: ["topic-1"], imageData: { fileCollections: [{ id: "image-1" }] } },
            { tags: ["topic-1"], imageData: { fileCollections: [{ id: "image-1" }] } },
        );
        expect(specific.score).toBeGreaterThan(generic.score);
        expect(specific.evidence.map((item) => item.code)).toEqual(
            expect.arrayContaining([
                "shared_tags",
                "shared_image_references",
                "shared_link_targets",
            ]),
        );
        expect(specific).not.toHaveProperty("confidence");
    });
});
