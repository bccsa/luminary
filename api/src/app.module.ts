import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { JwtModule } from "@nestjs/jwt";
import { AppController } from "./app.controller";
import { DbService } from "./db/db.service";
import { Socketio } from "./socketio";
import { S3Service } from "./s3/s3.service";
import configuration from "./configuration";
import { utilities as nestWinstonModuleUtilities, WinstonModule } from "nest-winston";
import { ChangeRequestService } from "./endpoints/changeRequest.service";
import { ChangeRequestController } from "./endpoints/changeRequest.controller";
import * as winston from "winston";
import { QueryService } from "./endpoints/query.service";
import { QueryController } from "./endpoints/query.controller";
import { FtsSearchService } from "./endpoints/ftsSearch.service";
import { FtsSearchController } from "./endpoints/ftsSearch.controller";
import { StorageStatusController } from "./endpoints/storageStatus.controller";
import { EncoderConfigController } from "./endpoints/encoderConfig.controller";
import { SidecarController } from "./endpoints/sidecar.controller";
import { AuthIdentityService } from "./auth/authIdentity.service";
import { IdentityCacheService } from "./auth/identityCache.service";
import { QueryRateLimiterService } from "./ratelimit/queryRateLimiter.service";
import { ChangeRequestRateLimiterService } from "./ratelimit/changeRequestRateLimiter.service";
import { SidecarRateLimiterService } from "./ratelimit/sidecarRateLimiter.service";
import { McpRateLimiterService } from "./ratelimit/mcpRateLimiter.service";
import { McpController } from "./mcp/mcp.controller";
import { McpService } from "./mcp/mcp.service";
import { EditorialProposalService } from "./editorial/editorialProposal.service";
import { EditorialProposalController } from "./editorial/editorialProposal.controller";
import { RegroupingProposalService } from "./editorial/regroupingProposal.service";

let winstonTransport: winston.transport;
if (!process.env.NODE_ENV || process.env.NODE_ENV === "development") {
    winstonTransport = new winston.transports.Console({
        format: winston.format.combine(
            nestWinstonModuleUtilities.format.nestLike("Luminary", {
                colors: true,
                prettyPrint: true,
            }),
        ),
    });
} else {
    winstonTransport = new winston.transports.File({
        filename: "api.log",
        maxFiles: 5,
        maxsize: 1000000,
        tailable: true,
    });
}

@Module({
    imports: [
        WinstonModule.forRoot({
            level: "info",
            format: winston.format.combine(winston.format.timestamp(), winston.format.json()),
            transports: [winstonTransport],
        }),
        ConfigModule.forRoot({
            load: [configuration],
        }),
        JwtModule.register({
            global: true,
        }),
    ],
    controllers: [
        EditorialProposalController,
        AppController,
        ChangeRequestController,
        QueryController,
        FtsSearchController,
        StorageStatusController,
        EncoderConfigController,
        SidecarController,
        McpController,
    ],
    providers: [
        DbService,
        Socketio,
        S3Service,
        QueryService,
        QueryRateLimiterService,
        SidecarRateLimiterService,
        ChangeRequestRateLimiterService,
        McpRateLimiterService,
        McpService,
        EditorialProposalService,
        RegroupingProposalService,
        FtsSearchService,
        ChangeRequestService,
        AuthIdentityService,
        IdentityCacheService,
    ],
})
export class AppModule {}
