import configuration, { DEFAULT_USER_ACTIVITY_LIMITS } from "./configuration";

describe("configuration", () => {
    let originalEnv: NodeJS.ProcessEnv;

    beforeEach(() => {
        originalEnv = { ...process.env };
        delete process.env.USER_ACTIVITY_MAX_REFERENCE_LENGTH;
        delete process.env.USER_ACTIVITY_MAX_HIGHLIGHT_TEXT_LENGTH;
    });

    afterEach(() => {
        process.env = originalEnv;
    });

    it("exposes the optional user-data configuration independently of the encryption key", () => {
        delete process.env.DB_USERDATA_DATABASE;
        delete process.env.USER_DATA_ID_SECRET;
        expect(configuration().userData).toEqual({
            database: undefined,
            idSecret: undefined,
            ...DEFAULT_USER_ACTIVITY_LIMITS,
        });
        process.env.DB_USERDATA_DATABASE = "luminary-user-data";
        process.env.USER_DATA_ID_SECRET = "dedicated-secret";
        process.env.ENCRYPTION_KEY = "different-secret";
        expect(configuration().userData).toEqual({
            database: "luminary-user-data",
            idSecret: "dedicated-secret",
            ...DEFAULT_USER_ACTIVITY_LIMITS,
        });
    });

    it("loads activity limits from the environment when configuration is created", () => {
        process.env.USER_ACTIVITY_MAX_REFERENCE_LENGTH = "1024";
        process.env.USER_ACTIVITY_MAX_HIGHLIGHT_TEXT_LENGTH = "12000";
        expect(configuration().userData).toMatchObject({
            maxReferenceLength: 1024,
            maxHighlightTextLength: 12000,
        });
    });

    it.each(["", "0", "-1", "1.5", "not-a-number", "12chars", "Infinity", "9007199254740992"])(
        "keeps default activity limits for invalid values: %s",
        (value) => {
            process.env.USER_ACTIVITY_MAX_REFERENCE_LENGTH = value;
            process.env.USER_ACTIVITY_MAX_HIGHLIGHT_TEXT_LENGTH = value;
            expect(configuration().userData).toMatchObject(DEFAULT_USER_ACTIVITY_LIMITS);
        },
    );

    it("should use default values when env vars are not set", () => {
        delete process.env.SYNC_TOLERANCE;
        delete process.env.DB_MAX_SOCKETS;
        delete process.env.S3_IMG_QUALITY;
        delete process.env.MAX_HTTP_BUFFER_SIZE;

        const config = configuration();

        expect(config.sync.tolerance).toBe(1000);
        expect(config.database.maxSockets).toBe(512);
        expect(config.imageProcessing.imageQuality).toBe(80);
        expect(config.socketIo.maxHttpBufferSize).toBe(1e7);
    });

    it("should use env vars when set", () => {
        process.env.SYNC_TOLERANCE = "4000";
        process.env.DB_MAX_SOCKETS = "256";
        process.env.S3_IMG_QUALITY = "90";

        const config = configuration();

        expect(config.sync.tolerance).toBe(4000);
        expect(config.database.maxSockets).toBe(256);
        expect(config.imageProcessing.imageQuality).toBe(90);
    });

    it("should fallback S3_MEDIA vars to S3 vars", () => {
        delete process.env.S3_MEDIA_ENDPOINT;
        delete process.env.S3_MEDIA_PORT;
        delete process.env.S3_MEDIA_USE_SSL;
        delete process.env.S3_MEDIA_ACCESS_KEY;
        delete process.env.S3_MEDIA_SECRET_KEY;
        delete process.env.S3_MEDIA_BUCKET;

        process.env.S3_ENDPOINT = "s3.example.com";
        process.env.S3_PORT = "443";
        process.env.S3_USE_SSL = "true";
        process.env.S3_ACCESS_KEY = "key1";
        process.env.S3_SECRET_KEY = "secret1";
        process.env.S3_AUDIO_BUCKET = "audio-bucket";

        const config = configuration();

        expect(config.s3Audio.endpoint).toBe("s3.example.com");
        expect(config.s3Audio.port).toBe(443);
        expect(config.s3Audio.useSSL).toBe(true);
        expect(config.s3Audio.accessKey).toBe("key1");
        expect(config.s3Audio.secretKey).toBe("secret1");
        expect(config.s3Audio.audioBucket).toBe("audio-bucket");
    });

    it("should fallback to localhost when no S3 endpoint is set", () => {
        delete process.env.S3_MEDIA_ENDPOINT;
        delete process.env.S3_ENDPOINT;

        const config = configuration();
        expect(config.s3Audio.endpoint).toBe("localhost");
    });

    it("should set bypassTemplateValidation from env var", () => {
        process.env.BYPASS_TEMPLATE_VALIDATION = "true";
        expect(configuration().validation.bypassTemplateValidation).toBe(true);

        process.env.BYPASS_TEMPLATE_VALIDATION = "false";
        expect(configuration().validation.bypassTemplateValidation).toBe(false);
    });

    it("should prefer S3_MEDIA vars over S3 vars", () => {
        process.env.S3_MEDIA_ENDPOINT = "media.example.com";
        process.env.S3_ENDPOINT = "s3.example.com";

        const config = configuration();
        expect(config.s3Audio.endpoint).toBe("media.example.com");
    });

    it("should default the query cost/rate-limit config", () => {
        delete process.env.QUERY_MAX_LIMIT;
        delete process.env.QUERY_EXPENSIVE_DOCS_EXAMINED;
        delete process.env.QUERY_EXPENSIVE_EXAMINED_RATIO;
        delete process.env.QUERY_RATE_LIMIT_ENABLED;
        delete process.env.QUERY_RATE_LIMIT_FREE_STRIKES;
        delete process.env.QUERY_RATE_LIMIT_BASE_BACKOFF_MS;
        delete process.env.QUERY_RATE_LIMIT_MAX_BACKOFF_MS;
        delete process.env.QUERY_RATE_LIMIT_STRIKE_DECAY_MS;

        const config = configuration();
        expect(config.query.maxLimit).toBe(500);
        expect(config.query.expensiveDocsExamined).toBe(1000);
        expect(config.query.expensiveExaminedRatio).toBe(10);
        expect(config.query.rateLimit).toEqual({
            enabled: false,
            freeStrikes: 3,
            baseBackoffMs: 5000,
            maxBackoffMs: 300000,
            strikeDecayMs: 600000,
        });
    });

    it("should read query rate-limit config from env vars", () => {
        process.env.QUERY_RATE_LIMIT_ENABLED = "true";
        process.env.QUERY_RATE_LIMIT_FREE_STRIKES = "5";
        process.env.QUERY_EXPENSIVE_DOCS_EXAMINED = "2000";

        const config = configuration();
        expect(config.query.rateLimit.enabled).toBe(true);
        expect(config.query.rateLimit.freeStrikes).toBe(5);
        expect(config.query.expensiveDocsExamined).toBe(2000);
    });

    it("should default the sidecar rate-limit config to enabled", () => {
        delete process.env.SIDECAR_RATE_LIMIT_READ_ENABLED;
        delete process.env.SIDECAR_RATE_LIMIT_READ_FREE_STRIKES;
        delete process.env.SIDECAR_RATE_LIMIT_PROBE_ENABLED;
        delete process.env.SIDECAR_RATE_LIMIT_PROBE_FREE_STRIKES;

        const config = configuration();
        expect(config.sidecar.rateLimit.read).toEqual({
            enabled: true,
            freeStrikes: 30,
            baseBackoffMs: 2000,
            maxBackoffMs: 60000,
            strikeDecayMs: 2000,
        });
        expect(config.sidecar.rateLimit.probe).toEqual({
            enabled: true,
            freeStrikes: 10,
            baseBackoffMs: 5000,
            maxBackoffMs: 300000,
            strikeDecayMs: 60000,
        });
    });

    it("should allow the sidecar rate limiters to be disabled and tuned via env vars", () => {
        process.env.SIDECAR_RATE_LIMIT_READ_ENABLED = "false";
        process.env.SIDECAR_RATE_LIMIT_PROBE_FREE_STRIKES = "3";

        const config = configuration();
        expect(config.sidecar.rateLimit.read.enabled).toBe(false);
        expect(config.sidecar.rateLimit.probe.freeStrikes).toBe(3);
    });

    it("should default the identity cache config", () => {
        delete process.env.IDENTITY_CACHE_TTL_MS;
        delete process.env.IDENTITY_CACHE_MAX_ENTRIES;

        const config = configuration();
        expect(config.identityCache).toEqual({
            ttlMs: 300000,
            maxEntries: 50000,
        });
    });

    it("should read identity cache config from env vars", () => {
        process.env.IDENTITY_CACHE_TTL_MS = "60000";
        process.env.IDENTITY_CACHE_MAX_ENTRIES = "10";

        const config = configuration();
        expect(config.identityCache).toEqual({
            ttlMs: 60000,
            maxEntries: 10,
        });
    });

    it("should fall back to defaults for non-numeric or zero identity cache values", () => {
        process.env.IDENTITY_CACHE_TTL_MS = "not-a-number";
        process.env.IDENTITY_CACHE_MAX_ENTRIES = "0";

        const config = configuration();
        expect(config.identityCache.ttlMs).toBe(300000);
        expect(config.identityCache.maxEntries).toBe(50000);
    });

    it("should fall back to defaults for negative identity cache values", () => {
        process.env.IDENTITY_CACHE_TTL_MS = "-1000";
        process.env.IDENTITY_CACHE_MAX_ENTRIES = "-5";

        const config = configuration();
        expect(config.identityCache.ttlMs).toBe(300000);
        expect(config.identityCache.maxEntries).toBe(50000);
    });

    it("honours BYPASS_TEMPLATE_VALIDATION outside production", () => {
        process.env.BYPASS_TEMPLATE_VALIDATION = "true";
        process.env.NODE_ENV = "development";

        expect(configuration().validation.bypassTemplateValidation).toBe(true);
    });

    it("ignores BYPASS_TEMPLATE_VALIDATION in production", () => {
        process.env.BYPASS_TEMPLATE_VALIDATION = "true";
        process.env.NODE_ENV = "production";

        expect(configuration().validation.bypassTemplateValidation).toBe(false);
    });
});
