import { afterEach, describe, expect } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { createTestBackgroundSubmissions } from "@ryot-io/plugin-client-sdk/testing";
import { DateTime, Effect } from "@ryot-io/plugin-kit/effect";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { findByRole, getAllByRole, getByRole, queryByRole, waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";

import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import {
	activityLogQuery,
	contextTarget,
	podcastRow,
	unplayed,
} from "../../tests/client/activity-log/fixtures";
import {
	EPISODIC_FIXTURE_CREDITS,
	EPISODIC_FIXTURE_LOG,
	EPISODIC_FIXTURE_RENDER,
	episodicCreditRow,
	episodicCreditsData,
	episodicEpisode,
	episodicEpisodePageData,
	episodicFixtureEpisodesQuery,
} from "../../tests/client/episodic/episodes-fixture";
import {
	WATCH_RECORDS,
	watchRecordRow,
	watchRecordsData,
} from "../../tests/client/episodic/watch-records-fixture";
import { galleryPageData } from "../../tests/client/gallery-fixture";
import {
	clickRyotElement,
	flushRyotClient,
	localDateTime,
	mountRyotClient,
} from "../../tests/client/test-support";
import { testMediaText } from "../../tests/client/test-text";
import { readsTableAlias } from "../../tests/ryotql-test-utils";
import { mediaCursorPageError } from "./cursor-page-state";
import { MediaEpisodePages, type MediaEpisodePagesCopy } from "./episodes";

const watchEntities = () => ({ update: () => undefined, dispose: () => undefined });

const contextQuery = activityLogQuery({ target: contextTarget() });

const EPISODES = "fixtureEpisodeEpisode";

const COPY: MediaEpisodePagesCopy = {
	empty: "No episodes.",
	error: mediaCursorPageError(testMediaText, "episodes"),
	loading: { title: testText("Loading"), detail: testText("Loading episodes.") },
};

afterEach(() => {
	document.body.innerHTML = "";
});

describe("episode details", () => {
	for (const compact of [true, false]) {
		it.live(
			`opens full details and restores focus in ${compact ? "compact" : "desktop"} layout`,
			() =>
				Effect.gen(function* () {
					const view = mountRyotClient(
						{
							watchEntities,
							query: (request) => {
								if (!readsTableAlias(request, EPISODES)) {
									return contextQuery(request);
								}
								return Effect.succeed(
									episodicEpisodePageData({
										episodes: [
											episodicEpisode({
												name: "The Arrival",
												description:
													"The **whole story** continues.\n\nAn unabridged second paragraph.",
											}),
										],
									}),
								);
							},
						},
						<MediaEpisodePages
							copy={COPY}
							nextUp={null}
							editable={false}
							safeAreaTop={12}
							compact={compact}
							entityId="parent-1"
							containerId="parent-1"
							log={EPISODIC_FIXTURE_LOG}
							render={EPISODIC_FIXTURE_RENDER}
							query={episodicFixtureEpisodesQuery}
						/>,
					);
					const trigger = yield* Effect.promise(() =>
						findByRole(view.container, "button", { name: "Open The Arrival" }),
					);
					clickRyotElement(trigger);
					const dialog = getByRole(document.body, "dialog", { name: "The Arrival" });
					clickRyotElement(getByRole(dialog, "button", { name: "More" }));
					expect(dialog.querySelector("strong")?.textContent).toBe("whole story");
					expect(dialog.textContent).toContain("An unabridged second paragraph.");
					clickRyotElement(getByRole(dialog, "button", { name: "Close episode details" }));
					expect(queryByRole(document.body, "dialog")).toBeNull();
					yield* Effect.promise(() => waitFor(() => expect(document.activeElement).toBe(trigger)));
					view.unmount();
				}),
			testTimeout,
		);
	}

	it.live(
		"opens the episode's own gallery over its details",
		() =>
			Effect.gen(function* () {
				const view = mountRyotClient(
					{
						watchEntities,
						query: (request) => {
							if (readsTableAlias(request, "galleryArtwork")) {
								return Effect.succeed(
									galleryPageData({
										assetStatus: { state: "running", availability: "partial" },
										images: [
											{ type: "remote", purpose: "still", url: "https://images.test/still.jpg" },
										],
									}),
								);
							}
							return readsTableAlias(request, EPISODES)
								? Effect.succeed(
										episodicEpisodePageData({
											episodes: [
												episodicEpisode({
													name: "The Arrival",
													assetStatus: { state: "idle", availability: "partial" },
												}),
											],
										}),
									)
								: contextQuery(request);
						},
					},
					<MediaEpisodePages
						compact
						copy={COPY}
						nextUp={null}
						editable={false}
						safeAreaTop={12}
						entityId="parent-1"
						containerId="parent-1"
						log={EPISODIC_FIXTURE_LOG}
						render={EPISODIC_FIXTURE_RENDER}
						query={episodicFixtureEpisodesQuery}
					/>,
				);
				clickRyotElement(
					yield* Effect.promise(() =>
						findByRole(view.container, "button", { name: "Open The Arrival" }),
					),
				);
				const details = getByRole(document.body, "dialog", { name: "The Arrival" });
				expect(getByRole(details, "button", { name: "The Arrival images" })).toBeDefined();
				clickRyotElement(getByRole(details, "button", { name: "Images" }));
				const gallery = getByRole(document.body, "dialog", { name: "The Arrival images" });
				yield* Effect.promise(() => findByRole(gallery, "button", { name: "View image 1" }));
				clickRyotElement(getByRole(gallery, "button", { name: "Close images" }));
				expect(getByRole(document.body, "dialog", { name: "The Arrival" })).toBeDefined();
				view.unmount();
			}),
		testTimeout,
	);

	for (const availability of ["missing", "none"] as const) {
		it.live(
			`${availability === "none" ? "omits" : "shows"} credits for an episode whose related data is ${availability}`,
			() =>
				Effect.gen(function* () {
					const creditDocuments: unknown[] = [];
					const view = mountRyotClient(
						{
							watchEntities,
							query: (request) => {
								if (readsTableAlias(request, "guestStarPerson")) {
									creditDocuments.push(bindTestRequest(request));
									return Effect.succeed(
										episodicCreditsData({
											crew: [
												episodicCreditRow({
													id: "person-2",
													name: "Scribe",
													roleCodes: null,
													roles: ["Writer"],
													creditKinds: ["crew"],
												}),
											],
											guestStars: [
												episodicCreditRow({
													roles: [],
													isGuest: true,
													id: "person-1",
													name: "Visitor",
													character: "Doctor",
													roleCodes: ["actor"],
												}),
											],
										}),
									);
								}
								if (!readsTableAlias(request, EPISODES)) {
									return contextQuery(request);
								}
								return Effect.succeed(
									episodicEpisodePageData({
										episodes: [
											episodicEpisode({
												name: "The Arrival",
												relatedPopulationStatus: { availability, state: "idle" },
											}),
										],
									}),
								);
							},
						},
						<MediaEpisodePages
							copy={COPY}
							nextUp={null}
							compact={false}
							editable={false}
							safeAreaTop={12}
							entityId="parent-1"
							containerId="parent-1"
							log={EPISODIC_FIXTURE_LOG}
							query={episodicFixtureEpisodesQuery}
							render={{ ...EPISODIC_FIXTURE_RENDER, credits: EPISODIC_FIXTURE_CREDITS }}
						/>,
					);
					yield* Effect.promise(() => flushRyotClient());
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(
								getByRole(view.container, "button", { name: "Open The Arrival" }),
							).toBeDefined(),
						),
					);
					clickRyotElement(getByRole(view.container, "button", { name: "Open The Arrival" }));
					const dialog = getByRole(document.body, "dialog", { name: "The Arrival" });
					yield* Effect.promise(() => flushRyotClient());
					if (availability === "none") {
						expect(creditDocuments).toEqual([]);
						expect(dialog.textContent).not.toContain("Guest stars");
						clickRyotElement(getByRole(dialog, "button", { name: "More episode actions" }));
						expect(queryByRole(document.body, "menuitem", { name: "Refresh details" })).toBeNull();
					} else {
						yield* Effect.promise(() =>
							waitFor(() => expect(dialog.textContent).toContain("Guest stars")),
						);
						expect(dialog.textContent).toContain("Visitor");
						expect(dialog.textContent).toContain("as Doctor");
						expect(dialog.textContent).toContain("Crew");
						expect(dialog.textContent).toContain("Scribe");
						expect(getByRole(dialog, "button", { name: "Full cast & crew" })).toBeDefined();
						clickRyotElement(getByRole(dialog, "button", { name: "More episode actions" }));
						expect(getByRole(document.body, "menuitem", { name: "Refresh details" })).toBeDefined();
					}
					view.unmount();
				}),
			testTimeout,
		);
	}

	for (const editable of [true, false]) {
		it.live(
			`${editable ? "offers" : "hides"} episode editing for ${editable ? "custom" : "provider"} parents`,
			() =>
				Effect.gen(function* () {
					const navigations: unknown[] = [];
					const view = mountRyotClient(
						{
							watchEntities,
							navigate: (_mode, target) => {
								navigations.push(target);
							},
							query: (request) =>
								readsTableAlias(request, EPISODES)
									? Effect.succeed(
											episodicEpisodePageData({
												episodes: [episodicEpisode({ name: "Pilot", id: "episode/1" })],
											}),
										)
									: contextQuery(request),
						},
						<MediaEpisodePages
							compact
							copy={COPY}
							nextUp={null}
							safeAreaTop={0}
							editable={editable}
							entityId="parent-1"
							containerId="parent-1"
							log={EPISODIC_FIXTURE_LOG}
							render={EPISODIC_FIXTURE_RENDER}
							query={episodicFixtureEpisodesQuery}
						/>,
					);
					yield* Effect.promise(() => flushRyotClient());
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(getByRole(view.container, "button", { name: "Open Pilot" })).toBeDefined(),
						),
					);
					clickRyotElement(getByRole(view.container, "button", { name: "Open Pilot" }));
					const dialog = getByRole(document.body, "dialog", { name: "Pilot" });
					clickRyotElement(getByRole(dialog, "button", { name: "More episode actions" }));
					const edit = queryByRole(document.body, "menuitem", { name: "Edit episode" });
					if (editable) {
						expect(edit).not.toBeNull();
						clickRyotElement(getByRole(document.body, "menuitem", { name: "Edit episode" }));
						expect(navigations).toEqual([
							{
								search: {},
								kind: "plugin-route",
								packageId: PLUGIN_PACKAGE_ID,
								path: "/podcast-episode/episode%2F1/edit",
							},
						]);
					} else {
						expect(edit).toBeNull();
					}
					view.unmount();
				}),
			testTimeout,
		);
	}
});

const NOW = DateTime.toEpochMillis(localDateTime({ day: 20, hour: 9, month: 10, year: 2026 }));

const mountDetails = (options: {
	readonly state?: string;
	readonly publishDate?: null | string;
	readonly watches?: readonly Record<string, unknown>[];
	readonly podcast?: Parameters<typeof activityLogQuery>[0]["podcast"];
}) => {
	const background = createTestBackgroundSubmissions(() =>
		Effect.succeed(`submission-${background.requests.length}`),
	);
	const logQuery = activityLogQuery({
		podcast: options.podcast ?? [],
		target: contextTarget({
			name: "Serial",
			schemaSlug: "podcast",
			podcastNextUp: {
				pageInfo: { limit: 1, hasMore: false },
				items: [{ ...unplayed, id: "p5", name: "Five", episodeNumber: 5, seasonNumber: null }],
			},
		}),
	});
	const view = mountRyotClient(
		{
			watchEntities: () => ({ update: () => undefined, dispose: () => undefined }),
			...background.adapter,
			query: (request) => {
				if (readsTableAlias(request, EPISODES)) {
					return Effect.succeed(
						episodicEpisodePageData({
							episodes: [
								episodicEpisode({
									id: "p1",
									episodeNumber: 1,
									name: "The Arrival",
									state: options.state ?? "untracked",
									publishDate: options.publishDate ?? "2026-10-01",
								}),
							],
						}),
					);
				}
				if (readsTableAlias(request, WATCH_RECORDS)) {
					return Effect.succeed(
						watchRecordsData(
							(options.watches ?? []).map((watch) => watchRecordRow({ entityId: "p1", ...watch })),
						),
					);
				}
				return logQuery(request);
			},
		},
		<MediaEpisodePages
			compact
			copy={COPY}
			nextUp={null}
			safeAreaTop={0}
			editable={false}
			entityId="parent-1"
			containerId="parent-1"
			log={EPISODIC_FIXTURE_LOG}
			render={EPISODIC_FIXTURE_RENDER}
			query={episodicFixtureEpisodesQuery}
		/>,
	);
	return { view, requests: background.requests };
};

const openDetails = (mounted: ReturnType<typeof mountDetails>) =>
	Effect.gen(function* () {
		yield* Effect.promise(() => mounted.view.setTime(NOW));
		yield* Effect.promise(() =>
			waitFor(() =>
				clickRyotElement(getByRole(mounted.view.container, "button", { name: "Open The Arrival" })),
			),
		);
		return getByRole(document.body, "dialog", { name: "The Arrival" });
	});

const clickUnmark = (dialog: HTMLElement) =>
	clickRyotElement(getByRole(dialog, "button", { name: "Mark not listened" }));

const openMenu = (dialog: HTMLElement) => {
	clickRyotElement(getByRole(dialog, "button", { name: "More episode actions" }));
	return getAllByRole(document.body, "menuitem").map((item) => ({
		name: item.textContent,
		disabled: item.getAttribute("aria-disabled") === "true",
	}));
};

describe("episode details actions", () => {
	it.live(
		"marks the episode with a single episodes entry",
		() =>
			Effect.gen(function* () {
				const mounted = mountDetails({});
				const dialog = yield* openDetails(mounted);
				clickRyotElement(getByRole(dialog, "button", { name: "Mark listened" }));
				yield* Effect.promise(() => waitFor(() => expect(mounted.requests).toHaveLength(1)));
				expect(mounted.requests[0]).toMatchObject({
					slug: "media-activity-log",
					label: { params: { verb: "listen" }, key: "log.quick.episode-text" },
					input: {
						entry: {
							kind: "episodes",
							when: { kind: "now" },
							episodeEntityIds: ["p1"],
							parentEntityId: "parent-1",
						},
					},
				});
				mounted.view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"keeps the menu in place from the moment the episode is marked until it is saved",
		() =>
			Effect.gen(function* () {
				const saving = mountDetails({});
				const dialog = yield* openDetails(saving);
				clickRyotElement(getByRole(dialog, "button", { name: "Mark listened" }));
				yield* Effect.promise(() => waitFor(() => expect(saving.requests).toHaveLength(1)));
				const whileSaving = openMenu(dialog);
				expect(whileSaving.filter(({ disabled }) => disabled).map(({ name }) => name)).toEqual([
					"Edit date and details",
					"Listened again",
				]);
				saving.view.unmount();
				document.body.innerHTML = "";
				const saved = mountDetails({ state: "complete" });
				expect(openMenu(yield* openDetails(saved))).toEqual(
					whileSaving.map(({ name }) => ({ name, disabled: false })),
				);
				saved.view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"removes one stored listen at once but asks before removing several",
		() =>
			Effect.gen(function* () {
				const once = mountDetails({ state: "complete", watches: [{ id: "listen-1" }] });
				clickUnmark(yield* openDetails(once));
				yield* Effect.promise(() => waitFor(() => expect(once.requests).toHaveLength(1)));
				expect(once.requests[0]).toMatchObject({
					slug: "media-activity-delete",
					input: { eventIds: ["listen-1"] },
					label: { key: "episode.unmarked" },
				});
				once.view.unmount();
				document.body.innerHTML = "";
				const twice = mountDetails({
					state: "complete",
					watches: [{ id: "listen-2" }, { id: "listen-1" }],
				});
				clickUnmark(yield* openDetails(twice));
				const confirmation = yield* Effect.promise(() =>
					findByRole(document.body, "alertdialog", { name: "Delete 2 entries?" }),
				);
				expect(twice.requests).toEqual([]);
				clickRyotElement(getByRole(confirmation, "button", { name: "Delete 2 entries" }));
				yield* Effect.promise(() => waitFor(() => expect(twice.requests).toHaveLength(1)));
				expect(twice.requests[0]).toMatchObject({
					label: { key: "episode.unmarked" },
					input: { eventIds: ["listen-2", "listen-1"] },
				});
				twice.view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"keeps how far a listen got when it unmarks the episode",
		() =>
			Effect.gen(function* () {
				const mounted = mountDetails({
					state: "complete",
					watches: [
						{ id: "finish" },
						{ id: "end", eventSchemaSlug: "progress", properties: { progressPercent: 100 } },
						{ id: "half", eventSchemaSlug: "progress", properties: { progressPercent: 50 } },
					],
				});
				clickUnmark(yield* openDetails(mounted));
				yield* Effect.promise(() => waitFor(() => expect(mounted.requests).toHaveLength(1)));
				expect(mounted.requests[0]).toMatchObject({ input: { eventIds: ["finish", "end"] } });
				mounted.view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"marks from the list and opens the stored listen of a marked episode",
		() =>
			Effect.gen(function* () {
				const rowCheck = (mounted: ReturnType<typeof mountDetails>, name: string) =>
					Effect.promise(() => findByRole(mounted.view.container, "button", { name }));
				const untracked = mountDetails({ publishDate: "1969-10-01" });
				clickRyotElement(yield* rowCheck(untracked, "Mark E1 listened"));
				yield* Effect.promise(() => waitFor(() => expect(untracked.requests).toHaveLength(1)));
				expect(untracked.requests[0]).toMatchObject({
					input: { entry: { kind: "episodes", episodeEntityIds: ["p1"] } },
				});
				untracked.view.unmount();
				document.body.innerHTML = "";
				const complete = mountDetails({ state: "complete", watches: [{ id: "listen-1" }] });
				clickRyotElement(yield* rowCheck(complete, "E1 listened, change or unmark"));
				clickRyotElement(getByRole(document.body, "menuitem", { name: "Edit date and details" }));
				const sheet = yield* Effect.promise(() =>
					findByRole(document.body, "dialog", { name: "Edit activity" }),
				);
				expect(sheet).toBeDefined();
				expect(complete.requests).toEqual([]);
				complete.view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"hides both actions for an upcoming episode but not one airing today",
		() =>
			Effect.gen(function* () {
				const upcoming = mountDetails({ publishDate: "2026-10-21" });
				const upcomingDialog = yield* openDetails(upcoming);
				expect(queryByRole(upcomingDialog, "button", { name: "Mark listened" })).toBeNull();
				expect(queryByRole(upcomingDialog, "button", { name: "Log with details…" })).toBeNull();
				upcoming.view.unmount();
				document.body.innerHTML = "";
				const today = mountDetails({ publishDate: "2026-10-20" });
				const todayDialog = yield* openDetails(today);
				expect(getByRole(todayDialog, "button", { name: "Mark listened" })).toBeDefined();
				expect(getByRole(todayDialog, "button", { name: "Log with details…" })).toBeDefined();
				today.view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"replaces the details with the log sheet on an episode beyond the first picker page",
		() =>
			Effect.gen(function* () {
				const mounted = mountDetails({ podcast: [[podcastRow(5)], [podcastRow(1)]] });
				const dialog = yield* openDetails(mounted);
				clickRyotElement(getByRole(dialog, "button", { name: "Log with details…" }));
				const sheet = yield* Effect.promise(() =>
					waitFor(() => {
						const found = getByRole(document.body, "dialog", { name: "Log activity" });
						getByRole(found, "button", { name: "Mark E1 listened" });
						return found;
					}),
				);
				expect(getByRole(sheet, "radio", { name: "E5 · Next up" })).toBeDefined();
				expect(queryByRole(sheet, "radio", { name: "E1" })).toBeNull();
				expect(
					queryByRole(document.body, "dialog", { hidden: true, name: "The Arrival" }),
				).toBeNull();
				expect(mounted.requests).toEqual([]);
				mounted.view.unmount();
			}),
		testTimeout,
	);
});
