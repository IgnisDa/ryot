import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import { localDateOf, startOfLocalDay } from "@ryot-io/contract/modules/analytics/calendar";
import { CalendarDate } from "@ryot-io/contract/modules/analytics/reporting";
import { AssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import {
	type Dataset,
	type PublishedFormat,
	type ShareRequest,
	SharingError,
} from "@ryot-io/contract/modules/publishing/schemas";
import type { RowsPageInfo } from "@ryot-io/contract/modules/ryotql/language";
import type { AuthorizationContext } from "@ryot-io/contract/oauth";
import { stampNamespace } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { collectionHeaderRecipe } from "@ryot-io/ryotql-recipes/collections";
import {
	decodePublishingOrder,
	decodePublishingRecord,
	decodePublishingSelection,
	publishingRecipe,
	publishingReferences,
} from "@ryot-io/ryotql-recipes/publishing";
import { readAllPages } from "@ryot-io/ryotql/paging";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { sql } from "drizzle-orm";
import type { Result } from "effect";
import {
	Array as Arr,
	Clock,
	Context,
	Effect,
	Layer,
	Metric,
	Option,
	Schema,
	Stream,
} from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";

import { makeEntryProjection } from "#modules/applications/publishing";
import { ManagedAssetsService } from "#modules/assets/storage/managed-assets";
import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { DefinitionCatalog } from "#modules/definitions/catalog";
import { RyotQLService } from "#modules/ryotql/service";
import { DatabaseSession } from "#platform/db/session";
import { generateOpaqueTicket } from "#platform/http/opaque-tickets";

import { PublishingRepository } from "./repository";

export const unavailable = () =>
	new SharingError({ reason: kernelMessage("error.publishing.unavailable") });
export const stale = () => new SharingError({ reason: kernelMessage("error.publishing.stale") });
const large = () => new SharingError({ reason: kernelMessage("error.publishing.large") });
type SectionRefresh = { readonly page: string; readonly title: string; readonly section: number };
const locator = Schema.decodeUnknownOption(AssetLocator);
const duration = Metric.histogram("ryot.publishing.capture_milliseconds", {
	boundaries: [50, 250, 1000, 5000, 15000, 45000],
});
const capturedBytes = Metric.histogram("ryot.publishing.capture_bytes", {
	boundaries: [1024, 16384, 262144, 1048576, 8388608, 25165824],
});
const resize = (input: Uint8Array) =>
	Effect.tryPromise({
		catch: unavailable,
		try: () =>
			new Bun.Image(input, { maxPixels: 16000000 })
				.resize(300, 450, { fit: "inside" })
				.jpeg({ quality: 78 })
				.dataurl(),
	});
export class PageCapture extends Context.Service<PageCapture>()(
	"@ryot-io/kernel-backend/modules/publishing/capture/PageCapture",
	{
		make: Effect.gen(function* () {
			const db = yield* DatabaseSession;
			const repo = yield* PublishingRepository;
			const catalog = yield* DefinitionCatalog;
			const queries = yield* RyotQLService;
			const assets = yield* ManagedAssetsService;
			const storage = yield* ObjectStorageService;
			const http = yield* HttpClient.HttpClient;
			const thumbnail = Effect.fn("PageCapture.thumbnail")(
				function* (user: CurrentUserValue, asset: AssetLocator) {
					const bytes: Uint8Array[] = [];
					let total = 0;
					const consume = <E>(stream: Stream.Stream<Uint8Array, E>) =>
						Stream.runForEach(stream, (chunk) => {
							total += chunk.byteLength;
							if (total > 8 * 1024 * 1024) {
								return Effect.fail(large());
							}
							bytes.push(chunk);
							return Effect.void;
						});
					if (asset.type === "remote") {
						if (!asset.url.startsWith("https://")) {
							return null;
						}
						const response = yield* http
							.get(asset.url)
							.pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }));
						if (response.status !== 200) {
							return null;
						}
						yield* consume(response.stream);
					} else {
						yield* assets.verifyManagedAssetOwnership(user.id, [asset]);
						yield* consume(yield* storage.openObject(asset));
					}
					return yield* resize(Buffer.concat(bytes));
				},
				Effect.timeout("6 seconds"),
				Effect.orElseSucceed(() => null),
			);
			const entries = yield* makeEntryProjection;
			const executeFor =
				(user: CurrentUserValue, auth: undefined | AuthorizationContext) =>
				(input: Parameters<typeof queries.execute>[1]) =>
					auth
						? queries.execute(user, input, auth, true)
						: queries.executeForPluginAudience(user, input, { accessClass: "standard" }, true);

			const subjects = Effect.fnUntraced(function* (
				user: CurrentUserValue,
				auth: undefined | AuthorizationContext,
				source: Parameters<typeof publishingRecipe>[0],
				request: Pick<ShareRequest, "images" | "filter" | "details" | "automatic">,
				pluginId?: string,
			) {
				const execute = executeFor(user, auth);
				const collection = "collection" in source;
				const recipe = publishingRecipe(source);
				const output = yield* readAllPages(
					Effect.fnUntraced(function* (after) {
						const raw = yield* execute({
							pages: { items: after ? { after } : {} },
							source: { kind: "inline", document: recipe.document },
						});
						return yield* Effect.fromResult(recipe.decode(raw));
					}),
					{ maxItems: 10000 },
				);
				if (output.hasMore) {
					return yield* large();
				}
				const { plugins } = yield* catalog.forUser(user.id);
				const projections = new Map<
					string,
					NonNullable<NonNullable<PluginManifest["client"]>["entities"]>
				>();
				for (const plugin of plugins) {
					if (
						!plugin.isDefinitionEffective ||
						plugin.health !== "ready" ||
						!output.items.some((item) => item.presentation?.pluginId === plugin.pluginId)
					) {
						continue;
					}
					const revision = yield* catalog.revision(plugin.activeRevisionId);
					if (revision.sections.client?.entities) {
						projections.set(plugin.pluginId, revision.sections.client.entities);
					}
				}
				const selected = [];
				const format: PublishedFormat = collection ? "gallery" : "feature";
				for (const item of output.items) {
					if (
						item.restriction !== null ||
						(request.filter && !item.name.toLowerCase().includes(request.filter.toLowerCase()))
					) {
						continue;
					}
					const p = item.presentation;
					const mapping =
						p?.scope === "entity"
							? projections.get(p.pluginId)?.[p.schemaSlug]?.presentation?.publishing
							: undefined;
					if ((collection && !mapping) || (pluginId && p?.pluginId !== pluginId)) {
						continue;
					}
					const detail = request.details && mapping?.detail ? p?.data[mapping.detail] : null;
					const image =
						request.images && mapping?.image
							? Option.getOrNull(locator(p?.data[mapping.image]))
							: null;
					selected.push({
						image,
						format,
						name: item.name,
						subject: item.id,
						membershipId: request.automatic ? item.membershipId : null,
						detail:
							typeof detail === "string" || typeof detail === "number" ? String(detail) : null,
					});
				}

				return { selected, excluded: output.items.length - selected.length };
			});
			const additions = Effect.fnUntraced(function* (
				user: CurrentUserValue,
				auth: AuthorizationContext,
				pluginId: string,
				ids: readonly string[],
				part: Pick<ShareRequest, "images" | "details">,
			) {
				const result = new Map<string, { detail: null | string; image: null | AssetLocator }>();
				if (part.images || part.details) {
					for (const batch of Arr.chunksOf([...new Set(ids)], 100)) {
						const { selected } = yield* subjects(user, auth, { ids: batch }, part, pluginId);
						for (const item of selected) {
							result.set(item.subject, { image: item.image, detail: item.detail });
						}
					}
				}
				return result;
			});
			const project = Effect.fn("PageCapture.project")(function* (
				user: CurrentUserValue,
				auth: undefined | AuthorizationContext,
				request: ShareRequest,
			) {
				if (request.entry) {
					return yield* entries
						.capture(user.id, request.source.id, request.entry, request.title)
						.pipe(Effect.mapError(unavailable));
				}
				if (request.source.kind === "page") {
					return { excluded: 0, selected: [], title: request.title };
				}
				const { source } = request;
				const execute = executeFor(user, auth);
				const collection = source.kind === "collection";
				let title = request.title;
				if (collection) {
					const header = yield* Effect.fromResult(
						collectionHeaderRecipe.decode(
							yield* execute({
								arguments: { collectionId: source.id },
								source: { kind: "inline", document: collectionHeaderRecipe.document },
							}),
						),
					);
					if (!header) {
						return yield* unavailable();
					}
					title ??= header.name;
				}
				const { selected, excluded } = yield* subjects(
					user,
					auth,
					collection ? { collection: source.id } : { ids: [source.id] },
					request,
				);
				title ??= selected[0]?.name;
				if (!title || !selected.length) {
					return yield* new SharingError({ reason: kernelMessage("error.publishing.empty") });
				}
				return { title, selected, excluded };
			});
			const dataset = Effect.fn("PageCapture.dataset")(function* (user: CurrentUserValue) {
				const { plugins } = yield* catalog.forUser(user.id);
				const options = [];
				for (const plugin of plugins) {
					if (!plugin.isDefinitionEffective || !plugin.isExecutable || plugin.health !== "ready") {
						continue;
					}
					const revision = yield* catalog.revision(plugin.activeRevisionId);
					for (const [query, definition] of Object.entries(revision.sections.queries ?? {})) {
						if (definition.kind === "document" && definition.publishing) {
							const mapping = definition.publishing;
							options.push({
								...("images" in mapping && mapping.images ? { images: true } : {}),
								...("details" in mapping && mapping.details ? { details: true } : {}),
								...("plot" in mapping && mapping.plot
									? { plot: { design: mapping.plot, revision: plugin.activeRevisionId } }
									: {}),
								...(mapping.presentation === "sequence" || mapping.presentation === "article"
									? { choose: true }
									: {}),
								...(mapping.presentation === "article"
									? {
											text: stampNamespace(plugin.pluginId, mapping.text),
											percent: stampNamespace(plugin.pluginId, mapping.percent),
										}
									: {}),
								label: stampNamespace(plugin.pluginId, definition.publishing.label),
								dataset: { query, scope: plugin.scope, packageId: plugin.packageId },
							});
						}
					}
				}
				return options;
			});
			const resolve = Effect.fnUntraced(function* (
				user: CurrentUserValue,
				ref: typeof Dataset.Type,
			) {
				const declared = yield* catalog.declaredQuery(user.id, ref, ref.query);
				if (declared?.query.kind !== "document") {
					return yield* unavailable();
				}
				const definition = (yield* catalog.revision(declared.revisionId)).sections.queries?.[
					ref.query
				];
				if (definition?.kind !== "document" || !definition.publishing) {
					return yield* unavailable();
				}
				return {
					pluginId: declared.pluginId,
					revision: declared.revisionId,
					mapping: definition.publishing,
				};
			});
			const loadRows = Effect.fnUntraced(function* <T, E>(
				user: CurrentUserValue,
				auth: AuthorizationContext,
				ref: typeof Dataset.Type,
				output: string,
				decode: (
					value: unknown,
				) => Result.Result<
					{ readonly items: readonly T[]; readonly pageInfo: typeof RowsPageInfo.Type },
					E
				>,
			) {
				const rows = yield* readAllPages(
					Effect.fnUntraced(function* (after) {
						const result = yield* queries.executeForPluginAudience(
							user,
							{
								arguments: {},
								source: { ...ref, kind: "plugin" },
								pages: { [output]: after ? { after } : {} },
							},
							auth,
							true,
						);
						return yield* Effect.fromResult(decode(result.data[output]));
					}),
					{ maxItems: 10000 },
				);
				if (rows.hasMore) {
					return yield* large();
				}
				return rows.items;
			});
			const records = Effect.fn("PageCapture.records")(function* (
				user: CurrentUserValue,
				auth: AuthorizationContext,
				ref: typeof Dataset.Type,
			) {
				const { mapping } = yield* resolve(user, ref);
				if ("measure" in mapping) {
					return yield* unavailable();
				}
				if (mapping.presentation === "article") {
					const rows = yield* loadRows(user, auth, ref, mapping.output, decodePublishingRecord);
					return rows.map(({ id, at, name, text, percent }) => ({
						id,
						at,
						name,
						text: Boolean(text),
						percent: percent !== null,
					}));
				}
				if (mapping.presentation !== "sequence") {
					return yield* unavailable();
				}
				const rows = yield* loadRows(user, auth, ref, mapping.output, decodePublishingOrder);
				return rows.map(({ id, name }) => ({ id, name, text: false, percent: false }));
			}, Effect.mapError(unavailable));
			const snapshot = Effect.fn("PageCapture.snapshot")(function* (
				user: CurrentUserValue,
				auth: undefined | AuthorizationContext,
				request: ShareRequest,
				partial?: SectionRefresh,
			) {
				yield* db.run((q) =>
					q.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`),
				);
				const evidence = yield* repo.approval(user.id, request);
				const main = partial?.section
					? { excluded: 0, selected: [], title: partial.title }
					: yield* project(user, auth, request);
				const selected: Array<
					Omit<(typeof main.selected)[number], "format"> & {
						value?: number;
						section: number;
						format: PublishedFormat;
					}
				> = main.selected.map((item) => Object.assign({ section: 0 }, item));
				let excluded = main.excluded;
				for (const [index, part] of (request.sections ?? []).entries()) {
					if (partial && partial.section !== index + 1) {
						continue;
					}
					if (part.dataset) {
						if (part.source || !auth) {
							return yield* unavailable();
						}
						const ref = part.dataset;
						const { mapping, revision, pluginId } = yield* resolve(user, ref);
						if (
							part.plot &&
							(!("plot" in mapping) ||
								!mapping.plot ||
								revision !== part.plot.revision ||
								stableStringify(mapping.plot) !== stableStringify(part.plot.design))
						) {
							return yield* stale();
						}
						const choice = part.record;
						const base = { image: null, detail: null, section: index + 1, membershipId: null };
						if (
							(part.images && !("images" in mapping && mapping.images)) ||
							(part.details && !("details" in mapping && mapping.details))
						) {
							return yield* unavailable();
						}
						if (!("measure" in mapping)) {
							if (mapping.presentation === "article") {
								if (!choice || (!choice.text && !choice.percent)) {
									return yield* unavailable();
								}
								const options = yield* loadRows(
									user,
									auth,
									ref,
									mapping.output,
									decodePublishingRecord,
								);
								const row = options.find((item) => item.id === choice.id);
								if (
									!row ||
									(choice.text && !row.text) ||
									(choice.percent && row.percent === null)
								) {
									return yield* unavailable();
								}
								selected.push({
									...base,
									name: row.name,
									subject: row.subject,
									format: mapping.presentation,
									detail: choice.text ? row.text : null,
									image:
										(yield* additions(user, auth, pluginId, [row.subject], part)).get(row.subject)
											?.image ?? null,
									...(choice.percent && row.percent !== null ? { value: row.percent } : {}),
								});
								if (selected.length > 10000) {
									return yield* large();
								}
								continue;
							}
							let items = yield* loadRows(
								user,
								auth,
								ref,
								mapping.presentation === "sequence" ? mapping.related : mapping.output,
								decodePublishingSelection,
							);
							if (mapping.presentation === "sequence") {
								if (!choice || choice.text || choice.percent) {
									return yield* unavailable();
								}
								const options = yield* loadRows(
									user,
									auth,
									ref,
									mapping.output,
									decodePublishingOrder,
								);
								const match = options.find((item) => item.id === choice.id);
								if (!match) {
									return yield* unavailable();
								}
								const references = yield* Effect.fromResult(
									publishingReferences(match.references, mapping.reference, mapping.position),
								);
								const byId = new Map(items.map((item) => [item.id, item]));
								const ordered = [];
								for (const link of sortBy(references, "order")) {
									const row = byId.get(link.id);
									if (!row) {
										return yield* unavailable();
									}
									ordered.push(row);
								}
								items = ordered;
							} else if (choice) {
								return yield* unavailable();
							}
							if (!items.length) {
								return yield* unavailable();
							}
							if (selected.length + items.length > 10000) {
								return yield* large();
							}
							const extra = yield* additions(
								user,
								auth,
								pluginId,
								items.map((item) => item.id),
								part,
							);
							for (const item of items) {
								selected.push({
									...base,
									...extra.get(item.id),
									name: item.name,
									subject: item.id,
									format: mapping.presentation,
								});
							}
							continue;
						}
						if (choice) {
							return yield* unavailable();
						}
						const result = yield* queries.executeForPluginAudience(
							user,
							{ arguments: mapping.arguments, source: { ...ref, kind: "plugin" } },
							auth,
							true,
						);
						const data = result.data[mapping.output];
						if (data?.type !== "aggregate" || !data.items.length) {
							return yield* unavailable();
						}
						if (data.pageInfo?.hasMore || selected.length + data.items.length > 10000) {
							return yield* large();
						}
						const days = new Set<string>();
						for (const point of data.items) {
							let name = point[mapping.category];
							const value = point[mapping.measure];
							if (
								typeof name !== "string" ||
								typeof value !== "number" ||
								!Number.isFinite(value)
							) {
								return yield* unavailable();
							}
							if (mapping.presentation === "daily") {
								const zone = user.preferences.reportingTimeZone;
								if (
									!Schema.is(CalendarDate)(name.slice(0, 10)) ||
									!Number.isFinite(Date.parse(name))
								) {
									return yield* unavailable();
								}
								const day = localDateOf(name, zone);
								if (
									(name !== day && name !== startOfLocalDay(day, zone)) ||
									days.has(day) ||
									!Number.isSafeInteger(value) ||
									value < 0
								) {
									return yield* unavailable();
								}
								days.add(day);
								name = day;
							}
							selected.push({
								name,
								value,
								image: null,
								detail: null,
								section: index + 1,
								membershipId: null,
								subject: request.source.id,
								format: mapping.presentation,
							});
						}
						continue;
					}
					if (!part.source) {
						continue;
					}
					const more = yield* project(user, auth, { ...part, source: part.source });
					if (more.selected.length + selected.length > 10000) {
						return yield* large();
					}
					for (const item of more.selected) {
						selected.push({ ...item, section: index + 1 });
					}
					excluded += more.excluded;
				}
				if (!main.title || selected.length === 0) {
					return yield* new SharingError({ reason: kernelMessage("error.publishing.empty") });
				}
				return { evidence, selected, excluded, title: main.title };
			});
			const prepare = Effect.fn("PageCapture.prepare")(
				function* (
					user: CurrentUserValue,
					auth: undefined | AuthorizationContext,
					request: ShareRequest,
					partial?: SectionRefresh,
				) {
					const started = yield* Clock.currentTimeMillis;
					const { selected, ...meta } = yield* db
						.transaction(snapshot(user, auth, request, partial))
						.pipe(
							Effect.mapError((error) => (error instanceof SharingError ? error : unavailable())),
						);
					const existing = yield* repo.bySource(user.id, request.source);
					const retained = new Map<string, string[]>();
					if (existing?.edition && request.source.kind !== "entry") {
						for (const row of yield* repo.itemKeys(user.id, existing.id)) {
							const id = `${row.section}:${row.subject}`;
							const keys = retained.get(id) ?? [];
							keys.push(row.key);
							retained.set(id, keys);
						}
					}
					let size = 0;
					const items = yield* Effect.forEach(
						selected,
						Effect.fnUntraced(function* (item) {
							const key =
								(item.value === undefined
									? retained.get(`${item.section}:${item.subject}`)?.shift()
									: undefined) ?? generateOpaqueTicket();
							const jpeg = "jpeg" in item ? item.jpeg : undefined;
							let image = null;
							if (typeof jpeg === "string") {
								image = yield* resize(Buffer.from(jpeg, "base64"));
							} else if (item.image) {
								image = yield* thumbnail(user, item.image);
							}
							size +=
								Buffer.byteLength(item.name) +
								Buffer.byteLength(item.detail ?? "") +
								(image?.length ?? 0);
							if (size > 24 * 1024 * 1024) {
								return yield* large();
							}
							return {
								name: item.name,
								format: item.format,
								detail: item.detail,
								subject: item.subject,
								section: item.section,
								membershipId: item.membershipId,
								...(item.value === undefined ? {} : { value: item.value }),
								key,
								image,
							};
						}),
						{ concurrency: 4 },
					);
					yield* Metric.update(duration, (yield* Clock.currentTimeMillis) - started);

					if (partial) {
						const previous = (yield* repo.review(user.id, partial.page)).filter(
							(item) => item.section !== partial.section,
						);
						for (const item of previous) {
							size +=
								Buffer.byteLength(item.name) +
								Buffer.byteLength(item.detail ?? "") +
								(item.image?.length ?? 0);
						}
						if (size > 24 * 1024 * 1024 || previous.length + items.length > 10000) {
							return yield* large();
						}
						yield* Metric.update(capturedBytes, size);
						return {
							...meta,
							title: partial.title,
							items: [...items, ...previous].sort((a, b) => a.section - b.section),
						};
					}
					yield* Metric.update(capturedBytes, size);
					return { ...meta, items };
				},
				Effect.timeout("45 seconds"),
				Effect.mapError((error) => (error instanceof SharingError ? error : large())),
			);
			return {
				dataset,
				records,
				prepare,
				entryOptions: (user: CurrentUserValue, id: string) =>
					entries.options(user.id, id).pipe(Effect.mapError(unavailable)),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
