import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { integrationProviderEntitlement } from "@ryot-io/contract/modules/plugins/manifest/integrations";
import { Effect, Schema } from "effect";

const imports: Readonly<
	Record<
		string,
		null | { readonly section: string; readonly website?: false; readonly description: string }
	>
> = {
	"ryot/fitness:hevy": { section: "Fitness", description: "Completed workouts and their sets." },
	"ryot/media:imdb": {
		section: "Movies and shows",
		description: "Your watchlist or ratings list.",
	},
	"ryot/fitness:open_scale": {
		section: "Fitness",
		description: "Body measurements such as weight.",
	},
	"ryot/fitness:strong_app": {
		section: "Fitness",
		description: "Completed workouts and their sets.",
	},
	"ryot/media:igdb": {
		section: "Video games",
		description: "One IGDB list at a time, into a collection.",
	},
	"ryot/media:movary": {
		section: "Movies and shows",
		description: "Movie history, ratings and watchlist.",
	},
	"ryot/media:netflix": {
		section: "Movies and shows",
		description: "Viewing activity, ratings and My List.",
	},
	"ryot/media:spotify": {
		section: "Music",
		description: "Every song you listened to the end, from your history.",
	},
	"ryot/media:grouvee": {
		section: "Video games",
		description: "Games, play dates, reviews, ratings and shelves.",
	},
	"ryot/media:jellyfin": {
		section: "Movies and shows",
		description: "Watched movies and episodes, and favorites.",
	},
	"ryot/media:watcharr": {
		section: "Movies and shows",
		description: "Movies, shows, episode history and reviews.",
	},
	"ryot/media:myanimelist": {
		section: "Anime and manga",
		description: "Anime and manga progress, scores and status.",
	},
	"ryot/media:youtube": {
		section: "Videos",
		description: "Videos you watched, songs, playlists and subscribed channels.",
	},
	"ryot/media:storygraph": {
		section: "Books and audiobooks",
		description: "Books, read dates, ratings, reviews and tags.",
	},
	"ryot/media:plex": {
		section: "Movies and shows",
		description: "Movies and episodes you've watched on your Plex server.",
	},
	"ryot/media:goodreads": {
		section: "Books and audiobooks",
		description: "Books, read dates, ratings, reviews and shelves.",
	},
	"ryot/media:trakt": {
		section: "Movies and shows",
		description: "History, ratings, watchlist, lists and your Trakt collection.",
	},
	"ryot/media:hardcover": {
		section: "Books and audiobooks",
		description: "Books, reading dates, reviews, lists and owned books.",
	},
	"ryot/media:audiobookshelf": {
		section: "Books and audiobooks",
		description: "Finished audiobooks, ebooks and podcast episodes.",
	},
	"ryot/media:anilist": {
		section: "Anime and manga",
		description: "Anime and manga progress, scores, reviews, favorites and custom lists.",
	},
	"ryot/media:media_tracker": {
		section: "Movies and shows",
		description: "Movies, shows, books, audiobooks and games, with history and lists.",
	},
	"ryot/media:media-history": {
		website: false,
		section: "Ryot's own formats",
		description: "A simple file of watch history and reviews you write yourself.",
	},
};

const integrations: Readonly<
	Record<
		string,
		null | { readonly docsPath: string; readonly service?: string; readonly description: string }
	>
> = {
	"ryot/media:spotify": {
		docsPath: "/integrations/spotify",
		description: "Records songs you finish on Spotify.",
	},
	"ryot/media:kodi": {
		docsPath: "/integrations/kodi",
		description: "Records movies and episodes you play in Kodi.",
	},
	"ryot/media:anilist": {
		docsPath: "/integrations/anilist",
		description: "Follows your AniList anime and manga list.",
	},
	"ryot/media:komga": {
		docsPath: "/integrations/komga",
		description: "Keeps comics, manga and books you're reading in step.",
	},
	"ryot/media:sonarr": {
		docsPath: "/integrations/sonarr",
		description: "Sends shows you add to chosen collections to Sonarr.",
	},
	"ryot/media:radarr": {
		docsPath: "/integrations/radarr",
		description: "Sends movies you add to chosen collections to Radarr.",
	},
	"ryot/media:youtube": {
		docsPath: "/integrations/youtube",
		description: "Records the videos you watch and the songs you play.",
	},
	"ryot/media:streaming_websites": {
		docsPath: "/integrations/streaming-websites",
		description: "Records what you watch on streaming sites.",
	},
	"ryot/media:emby": {
		service: "Emby",
		docsPath: "/integrations/emby-playback",
		description: "Records what you play in Emby as you watch it.",
	},
	"ryot/media:plex_sink": {
		service: "Plex",
		docsPath: "/integrations/plex-playback",
		description: "Records what you play in Plex as you watch it.",
	},
	"ryot/media:audiobookshelf": {
		docsPath: "/integrations/audiobookshelf",
		description: "Keeps audiobooks, ebooks and podcasts you're listening to in step.",
	},
	"ryot/media:emby_inventory": {
		service: "Emby",
		docsPath: "/integrations/emby-library",
		description: "Brings in the movies and episodes you own on Emby.",
	},
	"ryot/media:plex_yank": {
		service: "Plex",
		docsPath: "/integrations/plex-library",
		description: "Brings in watched titles and the copies you own from Plex.",
	},
	"ryot/media:jellyfin_sink": {
		service: "Jellyfin",
		docsPath: "/integrations/jellyfin-playback",
		description: "Records what you play in Jellyfin as you watch it.",
	},
	"ryot/media:jellyfin_inventory": {
		service: "Jellyfin",
		docsPath: "/integrations/jellyfin-library",
		description: "Brings in the movies and episodes you own on Jellyfin.",
	},
	"ryot/media:jellyfin_push": {
		service: "Jellyfin",
		docsPath: "/integrations/jellyfin-watched-status",
		description: "Marks titles watched in Jellyfin when you finish them in Ryot.",
	},
};

type RenderedManifest = {
	readonly manifest: PluginManifest;
	readonly renderName: (name: PluginManifest["metadata"]["name"]) => string;
};

const publish = <Entry extends { readonly slug: string }, Editorial, Row>(
	plugins: readonly RenderedManifest[],
	select: (manifest: PluginManifest) => readonly Entry[],
	editorial: Readonly<Record<string, null | Editorial>>,
	row: (entry: Entry, renderName: RenderedManifest["renderName"], info: Editorial) => Row,
) => {
	const entries = new Map<string, { entry: Entry; renderName: RenderedManifest["renderName"] }>(
		plugins.flatMap(({ manifest, renderName }) =>
			select(manifest).map(
				(entry) => [`${manifest.metadata.packageId}:${entry.slug}`, { entry, renderName }] as const,
			),
		),
	);
	for (const key of entries.keys()) {
		if (!Object.hasOwn(editorial, key)) {
			throw new Error(`Missing public catalog decision for ${key}`);
		}
	}
	return Object.entries(editorial).flatMap(([key, info]) => {
		const source = entries.get(key);
		if (!source) {
			throw new Error(`Public catalog decision has no shipped entry for ${key}`);
		}
		return info === null ? [] : [row(source.entry, source.renderName, info)];
	});
};

const importDocsPath = (source: PluginManifest["importSources"][number]) => {
	const url = source.exportHelp?.docsUrl;
	if (!url || !/^https:\/\/docs\.ryot\.io\/importing\/[a-z0-9-]+(?:\.html)?$/.test(url)) {
		throw new Error(`Published import ${source.slug} needs a link to its Ryot export guide`);
	}
	return new URL(url).pathname.replace(/\.html$/, "");
};

const output = new URL("../../../packages/product-facts/src/public-catalog.json", import.meta.url);

export const generatePublicCatalog = Effect.fnUntraced(function* (
	plugins: readonly RenderedManifest[],
) {
	const importSources = publish(
		plugins,
		(manifest) => manifest.importSources,
		imports,
		(entry, renderName, info) => ({
			section: info.section,
			name: renderName(entry.name),
			description: info.description,
			website: info.website ?? true,
			docsPath: importDocsPath(entry),
		}),
	);
	const integrationProviders = publish(
		plugins,
		(manifest) => manifest.integrationProviders,
		integrations,
		(entry, renderName, info) => {
			const name = renderName(entry.name);
			return {
				...info,
				name,
				lot: entry.lot,
				service: info.service ?? name,
				pro: integrationProviderEntitlement(entry) === "pro",
			};
		},
	);
	for (const { docsPath } of [...importSources, ...integrationProviders]) {
		const page = `../src/content/docs${docsPath}`;
		const hasMarkdown = yield* Effect.promise(() =>
			Bun.file(new URL(`${page}.md`, import.meta.url)).exists(),
		);
		if (
			!hasMarkdown &&
			!(yield* Effect.promise(() => Bun.file(new URL(`${page}.mdx`, import.meta.url)).exists()))
		) {
			throw new Error(`No docs page at ${docsPath}`);
		}
	}
	const json = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown, { space: "\t" }))({
		importSources,
		integrations: integrationProviders,
	});
	const contents = `${json}\n`;
	if (Bun.argv.includes("--write-public-catalog")) {
		yield* Effect.promise(() => Bun.write(output, contents));
	} else if ((yield* Effect.promise(() => Bun.file(output).text())) !== contents) {
		throw new Error(
			"Public catalog is out of date. Run bun apps/docs/tooling/generate-configuration.ts --write-public-catalog",
		);
	}
});
