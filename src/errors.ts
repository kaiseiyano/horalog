/**
 * An error whose message is written for, and safe to show to, the person who ran the command.
 * Anything else that is thrown is reported to them as a generic failure and logged.
 */
export class UserError extends Error {
	override name = "UserError";
}
