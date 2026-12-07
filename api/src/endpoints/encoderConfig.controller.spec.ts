import { Test, TestingModule } from "@nestjs/testing";
import { INestApplication, ValidationPipe } from "@nestjs/common";
import * as request from "supertest";
import { EncoderConfigController } from "./encoderConfig.controller";
import { DbService } from "../db/db.service";
import { WINSTON_MODULE_PROVIDER } from "nest-winston";
import { AuthGuard } from "../auth/auth.guard";
import * as permissionsService from "../permissions/permissions.service";

jest.mock("../validation/apiVersion", () => ({
    validateApiVersion: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("../util/encryption", () => ({
    retrieveCryptoData: jest.fn().mockResolvedValue({
        endpoint: "https://s3.example.com",
        accessKey: "key",
        secretKey: "secret",
        bucketName: "media",
    }),
}));

/**
 * The response is shaped as the encoder's session body, so the bucket's encode
 * settings must come out in the encoder's own field names — and their absence
 * must leave the encoder's defaults in charge rather than spelling them out.
 */
describe("EncoderConfigController", () => {
    let app: INestApplication;
    const mockGetDoc = jest.fn();
    const logger = { debug: jest.fn(), warn: jest.fn(), error: jest.fn(), info: jest.fn() };

    const bucket = (mediaEncoderSettings?: object) => ({
        docs: [
            {
                _id: "bucket-1",
                name: "Media",
                memberOf: ["group-editors"],
                publicUrl: "https://cdn.example.com/media",
                credential_id: "cred-1",
                ...(mediaEncoderSettings !== undefined && { mediaEncoderSettings }),
            },
        ],
    });

    beforeAll(async () => {
        const testingModule: TestingModule = await Test.createTestingModule({
            controllers: [EncoderConfigController],
            providers: [
                { provide: DbService, useValue: { getDoc: mockGetDoc } },
                { provide: WINSTON_MODULE_PROVIDER, useValue: logger },
            ],
        })
            .overrideGuard(AuthGuard)
            .useValue({
                canActivate: (context: any) => {
                    const req = context.switchToHttp().getRequest();
                    req.user = { groups: ["group-editors"], userId: "user-123" };
                    return true;
                },
            })
            .compile();

        app = testingModule.createNestApplication();
        app.useGlobalPipes(new ValidationPipe());
        await app.init();
    });

    afterAll(async () => {
        await app.close();
    });

    beforeEach(() => {
        mockGetDoc.mockReset();
        jest.spyOn(permissionsService.PermissionSystem, "verifyAccess").mockReturnValue(true);
    });

    const get = () =>
        request(app.getHttpServer()).get(
            "/storage/encoderconfig?bucketId=bucket-1&apiVersion=0.0.0",
        );

    it("encrypts by default, which was the behaviour before it became a setting", async () => {
        mockGetDoc.mockResolvedValue(bucket());

        const res = await get().expect(200);

        expect(res.body.encryption).toEqual({ required: true });
    });

    it("passes an explicit opt-out of encryption through", async () => {
        mockGetDoc.mockResolvedValue(bucket({ encrypted: false }));

        const res = await get().expect(200);

        expect(res.body.encryption).toEqual({ required: false });
    });

    it("omits the byte-range fields when unset, leaving the encoder's defaults in charge", async () => {
        mockGetDoc.mockResolvedValue(bucket());

        const res = await get().expect(200);

        expect(res.body).not.toHaveProperty("byteRange");
        expect(res.body).not.toHaveProperty("byteRangeMaxFileSizeMB");
        expect(res.body).not.toHaveProperty("audioByteRangeMaxFileSizeMB");
        expect(res.body).not.toHaveProperty("byteRangeBlockSeconds");
    });

    it("sends one chunk size as both the video and the audio limit", async () => {
        mockGetDoc.mockResolvedValue(bucket({ byteRange: true, chunkSizeMB: 100 }));

        const res = await get().expect(200);

        expect(res.body.byteRange).toBe(true);
        expect(res.body.byteRangeMaxFileSizeMB).toBe(100);
        expect(res.body.audioByteRangeMaxFileSizeMB).toBe(100);
    });

    it("sends the block length in the encoder's field name", async () => {
        mockGetDoc.mockResolvedValue(bucket({ byteRange: true, blockSeconds: 60 }));

        const res = await get().expect(200);

        expect(res.body.byteRangeBlockSeconds).toBe(60);
    });

    it("sends a block length of 0, which turns blocks off", async () => {
        mockGetDoc.mockResolvedValue(bucket({ byteRange: true, blockSeconds: 0 }));

        const res = await get().expect(200);

        expect(res.body.byteRangeBlockSeconds).toBe(0);
    });

    it("sends the block length when byte-range is left at its default", async () => {
        mockGetDoc.mockResolvedValue(bucket({ blockSeconds: 0 }));

        const res = await get().expect(200);

        expect(res.body.byteRangeBlockSeconds).toBe(0);
    });

    it("omits the block length when byte-range is off", async () => {
        mockGetDoc.mockResolvedValue(bucket({ byteRange: false, blockSeconds: 60 }));

        const res = await get().expect(200);

        expect(res.body).not.toHaveProperty("byteRangeBlockSeconds");
    });

    it("omits a stored null block length like an unset one", async () => {
        mockGetDoc.mockResolvedValue(bucket({ byteRange: true, blockSeconds: null }));

        const res = await get().expect(200);

        expect(res.body).not.toHaveProperty("byteRangeBlockSeconds");
    });

    it("still hands out the credentials and public URL beside the settings", async () => {
        mockGetDoc.mockResolvedValue(bucket({ encrypted: false }));

        const res = await get().expect(200);

        expect(res.body.s3.bucket).toBe("media");
        expect(res.body.publicBaseUrl).toBe("https://cdn.example.com/media");
    });

    describe("the record of who was given the bucket's keys", () => {
        const handedOut = () =>
            logger.info.mock.calls.filter(
                ([message]) => message === "Encoder credentials handed out",
            );

        beforeEach(() => logger.info.mockClear());

        it("names the user, the bucket and the document", async () => {
            mockGetDoc.mockImplementation(async (id: string) =>
                id === "bucket-1"
                    ? bucket()
                    : {
                          docs: [
                              {
                                  _id: "post-1",
                                  type: "post",
                                  memberOf: ["g"],
                                  mediaBucketId: "bucket-1",
                              },
                          ],
                      },
            );

            await request(app.getHttpServer())
                .get("/storage/encoderconfig?bucketId=bucket-1&apiVersion=0.0.0&parentId=post-1")
                .expect(200);

            expect(handedOut()).toEqual([
                [
                    "Encoder credentials handed out",
                    {
                        userId: "user-123",
                        bucketId: "bucket-1",
                        bucket: "Media",
                        parentId: "post-1",
                    },
                ],
            ]);
        });

        it("never holds the keys themselves", async () => {
            mockGetDoc.mockResolvedValue(bucket());

            const res = await get().expect(200);

            const logged = JSON.stringify(logger.info.mock.calls);
            expect(logged).not.toContain(res.body.s3.accessKey);
            expect(logged).not.toContain(res.body.s3.secretKey);
        });

        it("is not written when the keys are refused", async () => {
            mockGetDoc.mockResolvedValue(bucket());
            jest.spyOn(permissionsService.PermissionSystem, "verifyAccess").mockReturnValue(false);

            await get().expect(403);

            expect(handedOut()).toEqual([]);
        });
    });

    describe("for an edit of a post's existing video", () => {
        const post = (overrides: object = {}) => ({
            _id: "post-1",
            type: "post",
            memberOf: ["group-authors"],
            mediaBucketId: "bucket-1",
            ...overrides,
        });
        const docs = (parent?: object) =>
            mockGetDoc.mockImplementation(async (id: string) =>
                id === "bucket-1" ? bucket() : { docs: parent ? [parent] : [] },
            );
        const getFor = (parentId: string) =>
            request(app.getHttpServer()).get(
                `/storage/encoderconfig?bucketId=bucket-1&apiVersion=0.0.0&parentId=${parentId}`,
            );
        const grant = (edit: boolean) =>
            jest
                .spyOn(permissionsService.PermissionSystem, "verifyAccess")
                .mockImplementation((_memberOf, docType, permission) =>
                    docType === "storage" ? true : permission === "edit" && edit,
                );

        it("hands out the bucket's settings to someone who may edit the post", async () => {
            docs(post());
            grant(true);
            const res = await getFor("post-1").expect(200);
            expect(res.body.s3.bucket).toBe("media");
        });

        // Each refusal reads the same to the caller, and only the log says which it was.
        const refusedAs = async (parentId: string, reason: RegExp) => {
            logger.debug.mockClear();
            const res = await getFor(parentId).expect(404);
            expect(res.body.message).toBe("Document not found");
            expect(logger.debug).toHaveBeenCalledWith(
                expect.any(String),
                expect.objectContaining({ parentId, reason: expect.stringMatching(reason) }),
            );
        };

        it("refuses someone who may publish to the bucket but not edit the post", async () => {
            docs(post());
            grant(false);
            await refusedAs("post-1", /Edit permission/);
        });

        it("refuses when the post's media is in another bucket", async () => {
            docs(post({ mediaBucketId: "bucket-2" }));
            grant(true);
            await refusedAs("post-1", /bucket-2/);
        });

        it("refuses a document that is not a post or tag", async () => {
            docs({ _id: "x", type: "language", memberOf: [] });
            grant(true);
            await refusedAs("x", /not a post or tag/);
        });

        it("refuses a document that does not exist", async () => {
            docs();
            grant(true);
            await refusedAs("missing", /no such document/);
        });

        it("still needs the bucket's own permission", async () => {
            docs(post());
            jest.spyOn(permissionsService.PermissionSystem, "verifyAccess").mockReturnValue(false);
            await getFor("post-1").expect(403);
        });
    });
});
