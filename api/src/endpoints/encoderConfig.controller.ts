import {
    Controller,
    Get,
    Header,
    Query,
    UseGuards,
    Req,
    HttpException,
    HttpStatus,
    Inject,
} from "@nestjs/common";
import { WINSTON_MODULE_PROVIDER } from "nest-winston";
import { Logger } from "winston";
import { AuthGuard } from "../auth/auth.guard";
import { DbService } from "../db/db.service";
import { validateApiVersion } from "../validation/apiVersion";
import { PermissionSystem } from "../permissions/permissions.service";
import { AclPermission, DocType } from "../enums";
import { S3CredentialDto } from "../dto/S3CredentialDto";
import { retrieveCryptoData } from "../util/encryption";
import { FastifyRequest } from "fastify";

/**
 * Everything the local media encoder needs to write a collection to a bucket and
 * to publish a URL for it. Shaped for the encoder's `POST /api/cms/sessions` body
 * rather than for our own storage model, so the CMS forwards it without reshaping.
 */
export type EncoderConfigResponseDto = {
    s3: {
        endPoint: string;
        port: number;
        useSSL: boolean;
        bucket: string;
        accessKey: string;
        secretKey: string;
    };
    publicBaseUrl: string;
    encryption: { required: boolean };
    byteRange?: boolean;
    byteRangeMaxFileSizeMB?: number;
    audioByteRangeMaxFileSizeMB?: number;
    byteRangeBlockSeconds?: number;
};

/**
 * Hands out the S3 credentials for a media bucket.
 *
 * The encoder runs on the editor's own machine and uploads straight to the bucket,
 * so it needs real credentials — there is no path where the server does the upload
 * on its behalf. Credentials are stored encrypted and are not replicated to
 * clients, which is why they are fetched here rather than read off the Storage
 * document the CMS already holds.
 *
 * Gated on `Assign` rather than `View`: assigning a bucket is the right to publish
 * into it, which is exactly what these credentials confer. `View` is what the
 * status endpoint needs to render a connectivity dot, and is held far more widely.
 */
@Controller("storage")
export class EncoderConfigController {
    constructor(
        private readonly dbService: DbService,
        @Inject(WINSTON_MODULE_PROVIDER)
        private readonly logger: Logger,
    ) {}

    @Get("encoderconfig")
    @UseGuards(AuthGuard)
    // Live bucket credentials must not sit in a browser or proxy cache.
    @Header("Cache-Control", "no-store")
    async getEncoderConfig(
        @Query("bucketId") bucketId: string,
        @Query("apiVersion") apiVersion: string,
        @Req() request: FastifyRequest,
        @Query("parentId") parentId?: string,
    ): Promise<EncoderConfigResponseDto> {
        await validateApiVersion(apiVersion);

        const userDetails = request.user;

        if (!bucketId) {
            throw new HttpException("bucketId query parameter is required", HttpStatus.BAD_REQUEST);
        }

        const bucketResult = await this.dbService.getDoc(bucketId);
        if (!bucketResult.docs || bucketResult.docs.length === 0) {
            throw new HttpException(
                `Bucket configuration not found: ${bucketId}`,
                HttpStatus.NOT_FOUND,
            );
        }

        const bucket = bucketResult.docs[0];

        const hasPermission = PermissionSystem.verifyAccess(
            bucket.memberOf,
            DocType.Storage,
            AclPermission.Assign,
            userDetails.groups,
        );

        if (!hasPermission) {
            throw new HttpException(
                "Insufficient permissions to encode to this bucket",
                HttpStatus.FORBIDDEN,
            );
        }

        // Asked for a post's or tag's existing video (an edit of its chapters or audio
        // tracks), which writes into the bucket like an encode does: the bucket's own
        // gate above still stands, and the document's Edit permission is checked on top,
        // since the video is part of it. The bucket has to be that document's, or these
        // credentials would reach media the editor's grant on it says nothing about.
        //
        // Every refusal answers the same "not found", so the answer says nothing about
        // whether the document exists, what it is, or where its media is kept; the
        // reason goes to the debug log.
        if (parentId) {
            const parent = (await this.dbService.getDoc(parentId)).docs?.[0];
            const refusal = !parent
                ? "no such document"
                : parent.type !== DocType.Post && parent.type !== DocType.Tag
                  ? `not a post or tag (${parent.type})`
                  : !PermissionSystem.verifyAccess(
                          parent.memberOf,
                          parent.type,
                          AclPermission.Edit,
                          userDetails.groups,
                      )
                    ? "no Edit permission on the document"
                    : parent.mediaBucketId && parent.mediaBucketId !== bucketId
                      ? `the document's media is in bucket ${parent.mediaBucketId}`
                      : undefined;
            if (refusal) {
                this.logger.debug("Encoder config refused for a document's media", {
                    parentId,
                    bucketId,
                    userId: userDetails.userId,
                    reason: refusal,
                });
                throw new HttpException("Document not found", HttpStatus.NOT_FOUND);
            }
        }

        if (!bucket.credential_id) {
            throw new HttpException(
                `No credentials configured for bucket: ${bucket.name}`,
                HttpStatus.CONFLICT,
            );
        }

        if (!bucket.publicUrl) {
            throw new HttpException(
                `No public URL configured for bucket: ${bucket.name}. The encoder needs one to ` +
                    "publish a playable address for the collection it writes.",
                HttpStatus.CONFLICT,
            );
        }

        const credentials = await retrieveCryptoData<S3CredentialDto>(
            this.dbService,
            bucket.credential_id,
        );

        if (!credentials?.accessKey || !credentials?.secretKey || !credentials?.bucketName) {
            throw new HttpException(
                `Stored credentials for bucket ${bucket.name} are incomplete`,
                HttpStatus.CONFLICT,
            );
        }

        // These are the bucket's own long-lived keys, the same for every editor who encodes
        // into it, so this line is the only record of who has held them if one leaks.
        this.logger.info("Encoder credentials handed out", {
            userId: userDetails.userId,
            bucketId,
            bucket: bucket.name,
            ...(parentId && { parentId }),
        });

        // The encoder takes host, port and TLS as separate fields; we store one URL.
        // Split the same way S3Service does, so both reach the same endpoint.
        const url = new URL(credentials.endpoint);
        const useSSL = url.protocol === "https:";

        // The bucket's encode settings, in the encoder's own field names. Encryption
        // defaults to on — that was the behaviour before it became a setting — and
        // the byte-range fields are omitted when unset, leaving the encoder's
        // defaults in charge. One chunk size covers video and audio.
        const settings = bucket.mediaEncoderSettings ?? {};

        return {
            s3: {
                endPoint: url.hostname,
                port: parseInt(url.port) || (useSSL ? 443 : 80),
                useSSL,
                bucket: credentials.bucketName,
                accessKey: credentials.accessKey,
                secretKey: credentials.secretKey,
            },
            publicBaseUrl: bucket.publicUrl,
            encryption: { required: settings.encrypted !== false },
            ...(settings.byteRange !== undefined && { byteRange: settings.byteRange }),
            ...(settings.chunkSizeMB !== undefined && {
                byteRangeMaxFileSizeMB: settings.chunkSizeMB,
                audioByteRangeMaxFileSizeMB: settings.chunkSizeMB,
            }),
            // 0 is sent too, since it turns blocks off where absent leaves the encoder's
            // default; blocks only apply to byte-range output.
            ...(settings.byteRange !== false &&
                settings.blockSeconds != null && {
                    byteRangeBlockSeconds: settings.blockSeconds,
                }),
        };
    }
}
