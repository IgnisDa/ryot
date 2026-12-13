import { Schema } from "effect";

export const RECENT_DESTINATION_LIMIT = 8;

const RecentDestination = Schema.Struct({
	icon: Schema.String,
	href: Schema.String,
	label: Schema.String,
	group: Schema.String,
	scope: Schema.NullOr(Schema.Array(Schema.String)),
});
export type RecentDestination = typeof RecentDestination.Type;

export const RecentDestinations = Schema.Array(RecentDestination);

const isRecordLink = (href: string) => {
	const url = new URL(href, "http://recent.invalid");
	return (
		url.pathname.startsWith("/trackers/") &&
		(url.searchParams.has("entry") || url.searchParams.has("item"))
	);
};

export const recordRecent = (
	recents: readonly RecentDestination[],
	destination: RecentDestination,
) => {
	const kept = recents.filter(({ href }) => href !== destination.href && !isRecordLink(href));
	return (isRecordLink(destination.href) ? kept : [destination, ...kept]).slice(
		0,
		RECENT_DESTINATION_LIMIT,
	);
};
