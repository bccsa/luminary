import { Inject, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import * as nano from "nano";
import * as fs from "fs";
import * as path from "path";
import { WINSTON_MODULE_PROVIDER } from "nest-winston";
import { Logger } from "winston";
import { DatabaseConfig, UserDataConfig } from "../configuration";
import { UserActivityDto } from "../dto/UserActivityDto";
import { isEqualDoc } from "../util/isEqualDoc";
import { loadIndexNames } from "../db/indexNameRegistry";
import { USER_ACTIVITY_TYPES } from "./activityIdentity";
import { isSameActivity } from "./activityEquality";
import { USER_DESIGN_DOCS_DIR } from "../db/databaseAssets";

let indexNames: ReadonlySet<string>;
export function getUserDataIndexNames(): ReadonlySet<string> {
    return (indexNames ??= loadIndexNames(USER_DESIGN_DOCS_DIR));
}

@Injectable()
export class UserDataDbService {
    private connection: nano.DocumentScope<UserActivityDto>;
    private available = false;
    private initialization?: Promise<void>;

    constructor(
        private readonly config: ConfigService,
        @Inject(WINSTON_MODULE_PROVIDER) private readonly logger: Logger,
    ) {}

    get enabled(): boolean {
        return this.available;
    }

    /** One startup attempt, with no change feed, database creation or background retry loop. */
    initialize(): Promise<void> {
        return (this.initialization ??= this.initializeSource());
    }

    private async initializeSource(): Promise<void> {
        this.available = false;
        const settings = this.config.get<UserDataConfig>("userData");
        if (!settings?.database && !settings?.idSecret) return;
        if (!settings?.database || !settings?.idSecret) {
            this.logger.error(
                "User-data source disabled: set both DB_USERDATA_DATABASE and USER_DATA_ID_SECRET.",
            );
            return;
        }
        const database = this.config.get<DatabaseConfig>("database");
        if (settings.database === database.database) {
            this.logger.error(
                "User-data source disabled: DB_USERDATA_DATABASE must be a dedicated database.",
            );
            return;
        }
        try {
            this.connection = nano({
                url: database.connectionString,
                requestDefaults: { timeout: 10000 },
            }).use<UserActivityDto>(settings.database);
            // nano 10's declarations predate CouchDB 3's database properties.
            const info = (await this.connection.info()) as nano.DatabaseGetResponse & {
                props?: { partitioned?: boolean };
            };
            if (info.props?.partitioned !== true) {
                this.logger.error(
                    "User-data source disabled: DB_USERDATA_DATABASE must exist and be partitioned.",
                );
                return;
            }
            if (
                USER_ACTIVITY_TYPES.some(
                    (type) => !getUserDataIndexNames().has(`sync-${type}-index`),
                )
            ) {
                throw new Error("Missing user-data design documents");
            }
            for (const file of fs
                .readdirSync(USER_DESIGN_DOCS_DIR)
                .filter((f) => f.endsWith(".json"))) {
                const design = JSON.parse(
                    fs.readFileSync(path.join(USER_DESIGN_DOCS_DIR, file), "utf8"),
                );
                await this.upsertDesignDoc(design);
            }
            this.available = true;
            this.logger.info("User-data source enabled.");
        } catch (error) {
            // Do not log the connection string, the identity secret or owner keys.
            this.logger.error(
                "User-data source disabled: check the partitioned database and design documents.",
                {
                    statusCode: error.statusCode,
                    code: error.code,
                },
            );
        }
    }

    assertEnabled(): void {
        if (!this.available) throw new ServiceUnavailableException("User-data source is disabled");
    }

    async partitionedFind(owner: string, query: nano.MangoQuery) {
        this.assertEnabled();
        return this.connection.partitionedFind(owner, query);
    }

    /** Re-read after every conflict so a racing newer activity is never overwritten. */
    async upsert(
        owner: string,
        doc: UserActivityDto,
        maxRetries = 50,
    ): Promise<{ stale: boolean; doc: UserActivityDto }> {
        this.assertEnabled();
        const id = `${owner}:${doc._id}`;
        for (let attempt = 0; ; attempt++) {
            let stored: UserActivityDto | undefined;
            try {
                stored = await this.connection.get(id);
            } catch (error) {
                if (error.statusCode !== 404) throw error;
            }
            if (stored?.activityTimeUtc > doc.activityTimeUtc) return { stale: true, doc: stored };
            if (isSameActivity(stored, doc, id)) return { stale: false, doc: stored };
            // Fixed key order keeps one object shape; an undefined _rev is omitted on the wire.
            const candidate = {
                ...doc,
                _id: id,
                _rev: stored?._rev,
                updatedTimeUtc: Date.now(),
            } as UserActivityDto;
            try {
                // Copy rather than mutate: the driver may still hold the body it was given.
                const { rev } = await this.connection.insert(candidate);
                return { stale: false, doc: { ...candidate, _rev: rev } };
            } catch (error) {
                if (error.statusCode !== 409 || attempt >= maxRetries) throw error;
                await new Promise((resolve) =>
                    setTimeout(resolve, Math.floor(Math.random() * 10 * (attempt + 1))),
                );
            }
        }
    }

    private async read(id: string): Promise<UserActivityDto | undefined> {
        try {
            return await this.connection.get(id);
        } catch (error) {
            if (error.statusCode === 404) return undefined;
            throw error;
        }
    }

    private async upsertDesignDoc(design: any): Promise<void> {
        for (let attempt = 0; ; attempt++) {
            const stored = await this.read(design._id);
            if (isEqualDoc(stored, design)) return;
            try {
                await this.connection.insert({
                    ...design,
                    ...(stored?._rev ? { _rev: stored._rev } : {}),
                });
                return;
            } catch (error) {
                if (error.statusCode !== 409 || attempt >= 5) throw error;
            }
        }
    }
}
