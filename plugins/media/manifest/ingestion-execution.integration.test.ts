import { expect } from "bun:test";

import {
	hasValidExecutableDependencies,
	type SourcePlan,
} from "@ryot-io/contract/modules/plugins/execution";
import { evaluateIngestionReadiness } from "@ryot-io/contract/modules/plugins/ingestion-readiness";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { loadPluginSandboxScripts } from "@ryot-io/kernel-backend/modules/plugins/source.test-support";
import { pluginLoadLayer } from "@ryot-io/kernel-backend/modules/scripts/plugin-load.test-support";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { declaredManifest } from "../tests/declared-manifest";

layer(pluginLoadLayer, { excludeTestServices: true })((test) => {
	test.effect(
		"keeps source and integration executable closures and accepted plans separate",
		() =>
			Effect.gen(function* () {
				const compiled = yield* loadPluginSandboxScripts(new URL("..", import.meta.url).pathname);
				const scripts = compiled.map(({ script }) => script);
				const manifest = { ...declaredManifest, scripts };
				expect(hasValidExecutableDependencies(manifest)).toBe(true);
				const bySlug = new Map(scripts.map((script) => [script.slug, script]));
				const workflows = new Map<string, string>(
					declaredManifest.workflows.map((workflow) => [workflow.slug, workflow.scriptSlug]),
				);
				const closure = (root: string) => {
					const visited = new Set<string>();
					const pending = [root];
					const selectors = new Set<string>();
					while (pending.length) {
						const slug = pending.pop();
						assert(slug);
						if (visited.has(slug)) {
							continue;
						}
						visited.add(slug);
						const script = bySlug.get(slug);
						assert(script);
						for (const dependency of script.executableDependencies) {
							if (dependency.selection?.stage === "settings") {
								selectors.add(dependency.selection.id);
							}
							if (dependency.kind === "operation") {
								pending.push(dependency.slug);
							} else if (!dependency.slug.startsWith("kernel:")) {
								const target = workflows.get(dependency.slug);
								assert(target);
								pending.push(target);
							}
						}
					}
					return { scripts: [...visited], selectors: [...selectors].sort() };
				};
				const manual = closure("import");
				const integration = closure("integration");
				expect(manual.selectors).toEqual(["source-parser"]);
				expect(manual.scripts.filter((slug) => slug.startsWith("integration."))).toEqual([]);
				expect(integration.selectors).toEqual(["integration-adapter"]);
				for (const collector of [
					"import.spotify",
					"import.netflix",
					"import.trakt",
					"import.trakt-export",
					"import.media-history",
				]) {
					expect(integration.scripts).not.toContain(collector);
				}
				for (const provider of declaredManifest.integrationProviders) {
					if (provider.lot === "push") {
						continue;
					}
					const selection = provider.plan?.selections["integration-adapter"];
					assert(selection);
					for (const adapter of "value" in selection
						? [selection.value]
						: Object.values(selection.cases)) {
						expect(integration.scripts).toContain(adapter);
					}
				}
			}),
		testTimeout,
	);

	test.effect(
		"asks each import and integration for exactly the configuration all of its titles need",
		() =>
			Effect.gen(function* () {
				const compiled = yield* loadPluginSandboxScripts(new URL("..", import.meta.url).pathname);
				const metadata = {
					configLabels: {},
					availableConfigKeys: [],
					workflows: declaredManifest.workflows,
					scripts: compiled.map(({ script }) => script),
					oauthProviders: declaredManifest.oauthProviders ?? [],
				};
				const requirements = (
					source: { readonly slug: string; readonly plan?: undefined | SourcePlan },
					executable: { readonly operation: string; readonly kind: "script" | "workflow" },
					settingsSchema: PropertySchema<unknown>,
				) => {
					const field = Object.values(source.plan?.selections ?? {}).flatMap((selection) =>
						"cases" in selection ? [selection] : [],
					)[0];
					const missing = (settings?: Readonly<Record<string, unknown>>) =>
						evaluateIngestionReadiness({
							...executable,
							metadata,
							settings,
							settingsSchema,
							sourcePlan: source.plan,
						})
							.blockReasons.filter(({ code }) => code !== "connection-required")
							.map(({ key }) => key);
					return [
						[source.slug, missing()] as const,
						...Object.keys(field?.cases ?? {}).map(
							(value) =>
								[`${source.slug} (${value})`, missing({ [field?.field ?? ""]: value })] as const,
						),
					];
				};
				const tmdb = ["tmdbAccessToken"];
				expect(
					Object.fromEntries(
						declaredManifest.importSources.flatMap((source) =>
							requirements(
								source,
								{ kind: "workflow", operation: source.workflowSlug },
								source.inputSchema,
							),
						),
					),
				).toEqual({
					imdb: tmdb,
					plex: tmdb,
					anilist: [],
					youtube: [],
					trakt: tmdb,
					movary: tmdb,
					goodreads: [],
					netflix: tmdb,
					jellyfin: tmdb,
					storygraph: [],
					watcharr: tmdb,
					media_tracker: [],
					audiobookshelf: [],
					"media-history": [],
					"trakt (export)": tmdb,
					myanimelist: ["malClientId"],
					grouvee: ["giantBombApiKey"],
					hardcover: ["hardcoverApiKey"],
					igdb: ["twitchClientId", "twitchClientSecret"],
					spotify: ["spotifyClientId", "spotifyClientSecret"],
					"trakt (list)": ["tmdbAccessToken", "traktClientId"],
					"trakt (user)": ["tmdbAccessToken", "traktClientId"],
				});
				expect(
					Object.fromEntries(
						declaredManifest.integrationProviders.flatMap((provider) =>
							provider.lot === "push"
								? []
								: requirements(
										provider,
										{ kind: "script", operation: provider.scriptSlug },
										provider.settingsSchema,
									),
						),
					),
				).toEqual({
					komga: [],
					emby: tmdb,
					kodi: tmdb,
					youtube: [],
					plex_sink: tmdb,
					plex_yank: tmdb,
					jellyfin_sink: [],
					audiobookshelf: [],
					emby_inventory: tmdb,
					jellyfin_inventory: tmdb,
					streaming_websites: tmdb,
					"jellyfin_sink (tmdb)": tmdb,
					"jellyfin_sink (tvdb)": ["tvdbApiKey"],
					anilist: ["anilistClientId", "anilistClientSecret"],
					spotify: ["spotifyClientId", "spotifyClientSecret"],
				});
			}),
		testTimeout,
	);
});
