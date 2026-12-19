/** An error whose message is safe and useful to show the model. */
export class ToolError extends Error {
    constructor(
        message: string,
        readonly data?: Record<string, unknown>,
    ) {
        super(message);
    }
}
