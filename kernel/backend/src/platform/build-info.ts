import { Context } from "effect";

declare module "bun" {
	interface Env {
		readonly RYOT_VERSION?: string;
	}
}

// `bun build --define` only inlines the dotted member form.
export const RYOT_VERSION = process.env.RYOT_VERSION ?? "unknown";

/**
 * The release this server runs, which plugin compatibility compares archives and retained plugin
 * revisions against. It is the version the system configuration reports.
 */
export const ServerRelease = Context.Reference<string>(
	"@ryot-io/kernel-backend/platform/build-info/ServerRelease",
	{ defaultValue: () => RYOT_VERSION },
);
