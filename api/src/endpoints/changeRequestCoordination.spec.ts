import "reflect-metadata";
import { ChangeRequestService } from "./changeRequest.service";
import { processChangeRequest } from "../changeRequests/processChangeRequest";
import { ArticleMutationUnavailable } from "../editorial/articleMutationLock";
import { AckStatus, DocType } from "../enums";

jest.mock("../changeRequests/processChangeRequest", () => ({ processChangeRequest: jest.fn() }));

describe("transient article coordination responses", () => {
    const user = { userId: "editor", groups: ["g1"] };
    const request = { doc: { _id: "translation", type: DocType.Content, parentId: "post" } };
    let db: any, service: ChangeRequestService;
    beforeEach(() => {
        jest.mocked(processChangeRequest).mockReset();
        db = { getDoc: jest.fn().mockResolvedValue({ docs: [] }) };
        service = new ChangeRequestService(db, { invalidate: jest.fn() } as any);
    });

    it("returns HTTP 503 instead of a rejected ack so a client's queued edit survives a busy article", async () => {
        const error = new ArticleMutationUnavailable("Another article change is in progress");
        jest.mocked(processChangeRequest).mockRejectedValue(error);
        await expect(service.changeRequest(request, user)).rejects.toBe(error);
        expect(error.getStatus()).toBe(503);
        expect(db.getDoc).not.toHaveBeenCalled();
    });

    it("keeps the existing rejected-ack behavior for permanent document validation errors", async () => {
        jest.mocked(processChangeRequest).mockRejectedValue(new Error("No Translate access"));
        expect(await service.changeRequest(request, user)).toMatchObject({
            ack: AckStatus.Rejected,
            message: "No Translate access",
        });
    });
});
