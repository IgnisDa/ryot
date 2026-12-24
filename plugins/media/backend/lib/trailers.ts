type TrailerCandidate = { readonly name: null | string; readonly youtubeId: null | string };

const TRAILER_LIMIT = 6;
const YOUTUBE_ID = /^[\w-]{11}$/;

/** The title's trailers on YouTube, in the given order. */
export const youtubeTrailers = (candidates: readonly TrailerCandidate[]) => {
	const trailers = new Map<string, { readonly youtubeId: string; readonly name: null | string }>();
	for (const { name, youtubeId } of candidates) {
		if (youtubeId !== null && YOUTUBE_ID.test(youtubeId) && !trailers.has(youtubeId)) {
			trailers.set(youtubeId, { name, youtubeId });
		}
	}
	return [...trailers.values()].slice(0, TRAILER_LIMIT);
};

export const youtubeIdFromUrl = (value: null | string) => {
	const url = value === null ? null : URL.parse(value);
	const host = url?.hostname.replace(/^(www|m)\./, "");
	if (host === "youtu.be") {
		return url?.pathname.slice(1) ?? null;
	}
	return host === "youtube.com"
		? (url?.searchParams.get("v") ??
				url?.pathname.match(/^\/(?:embed|shorts|v)\/([^/]+)/)?.[1] ??
				null)
		: null;
};
