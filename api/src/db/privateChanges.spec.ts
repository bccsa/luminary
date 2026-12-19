import { EventEmitter } from "events";
import { DbService } from "./db.service";
import { DocType } from "../enums";

describe("private changes feed filtering (no database)", () => {
    it("does not replicate proposals or sidecars, and still advances the resume cursor", () => {
        const feed = new EventEmitter();
        const service: any = Object.create(DbService.prototype);
        EventEmitter.call(service);
        service.lastSeq = "now";
        service.db = { changesReader: { start: jest.fn(() => feed) } };
        const update = jest.fn();
        service.on("update", update);
        service.startChangesFeed();
        for (const type of [DocType.EditorialProposal, DocType.Sidecar]) {
            feed.emit("change", {
                seq: `${type}-seq`,
                doc: { _id: type, type, memberOf: ["public"] },
            });
            expect(service.lastSeq).toBe(`${type}-seq`);
        }
        expect(update).not.toHaveBeenCalled();
        feed.emit("change", { seq: "post-seq", doc: { _id: "post", type: DocType.Post } });
        expect(update).toHaveBeenCalledTimes(1);
        expect(service.lastSeq).toBe("post-seq");
    });
});
