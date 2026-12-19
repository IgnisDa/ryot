import {
	fragmentAudiences,
	fragmentKinds,
	releaseNoteSections,
	type upgradeActions,
} from "@ryot-io/contract/modules/release-notes/schemas";
import { sortBy } from "@ryot-io/ts-utils/lodash";

export type ReleaseSection = (typeof releaseNoteSections)[number];

type SectionEntry = {
	readonly kind: (typeof fragmentKinds)[number];
	readonly action?: (typeof upgradeActions)[number];
	readonly audience: (typeof fragmentAudiences)[number];
};

const belongs: Record<ReleaseSection, (entry: SectionEntry) => boolean> = {
	fix: ({ kind }) => kind === "fix",
	feature: ({ kind }) => kind === "feature",
	security: ({ kind }) => kind === "security",
	breaking: ({ kind }) => kind === "breaking",
	deprecation: ({ kind }) => kind === "deprecation",
	developers: ({ audience }) => audience === "developers",
	"after-upgrade": ({ action }) => action === "after-upgrade",
	"before-upgrade": ({ action }) => action === "before-upgrade",
};

export const releaseSections = <Entry extends SectionEntry>(entries: ReadonlyArray<Entry>) => {
	const sorted = sortBy(entries, [
		({ kind }) => fragmentKinds.indexOf(kind),
		({ audience }) => fragmentAudiences.indexOf(audience),
	]);
	return releaseNoteSections.flatMap((section, index) => {
		const earlier = releaseNoteSections.slice(0, index);
		const matching = sorted.filter(
			(entry) => belongs[section](entry) && !earlier.some((other) => belongs[other](entry)),
		);
		return matching.length === 0 ? [] : [{ section, entries: matching }];
	});
};
