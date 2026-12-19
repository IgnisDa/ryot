import { Schema } from "effect";

export const fragmentKinds = ["breaking", "security", "deprecation", "feature", "fix"] as const;
export const fragmentAudiences = ["users", "admins", "developers"] as const;
export const upgradeActions = ["before-upgrade", "after-upgrade"] as const;
export const releaseNoteSections = [
	"before-upgrade",
	"after-upgrade",
	"developers",
	"breaking",
	"security",
	"deprecation",
	"feature",
	"fix",
] as const;

export const PublishedRelease = Schema.Struct({
	date: Schema.String,
	intro: Schema.String,
	version: Schema.String,
	sections: Schema.Array(
		Schema.Struct({
			entries: Schema.Array(Schema.String),
			section: Schema.Literals(releaseNoteSections),
		}),
	),
});
export type PublishedRelease = typeof PublishedRelease.Type;

export const ReleaseNotesResponse = Schema.Struct({ releases: Schema.Array(PublishedRelease) });
