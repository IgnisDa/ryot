import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import { DbError } from "@ryot-io/contract/errors";
import { localDateOf } from "@ryot-io/contract/modules/analytics/calendar";
import type { RevertSetupChange } from "@ryot-io/contract/modules/applications/changes";
import type { EraseNote, PersonalNotes } from "@ryot-io/contract/modules/applications/history";
import type { AppChange, AppSettings } from "@ryot-io/contract/modules/applications/profiles";
import {
	APPLICATION_SHORTCUT_LIMIT,
	type ApplicationActionReference,
	ApplicationActionUnavailable,
	ApplicationConflict,
	type ApplicationHome,
	ApplicationHomeState,
	type ApplicationShortcut,
	type CaptureAnswers,
	type CaptureOperation,
	type CaptureRequest,
	type Customization,
	type CustomizationProposal,
	type EditForms,
	type InvokeApplicationAction,
	NumericActionOption,
	type PinAction,
	type Presentation,
	type ReplaceApplicationHome,
	type ReplaceApplicationSelection,
	type UpdatePagePreference,
} from "@ryot-io/contract/modules/applications/schemas";
import {
	type DesignGrant,
	type JournalNote,
	type PhotoRead,
	type PhotoUpload,
	type SetDesignAccess,
	type SetTrackerAccess,
	TrackerAnswers,
	type TrackerEdit,
	type TrackerFieldSet,
	type TrackerFieldsQuery,
	type TrackerProposal,
	type TrackerRead,
	TrackerResult,
	type TrackerSearch,
	type TrackerWrite,
	type UpdateTrackerFields,
} from "@ryot-io/contract/modules/applications/trackers";
import type { CommittedChanges } from "@ryot-io/contract/modules/changes/change-set";
import type { AuthorizationContext } from "@ryot-io/contract/oauth";
import { ApiKeyId, PluginId, PluginRevisionId } from "@ryot-io/contract/schema/brands";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { formattersFor } from "@ryot-io/i18n/formatters";
import { SOURCE_LOCALE } from "@ryot-io/i18n/locale";
import { type Message, stampNamespace } from "@ryot-io/i18n/message";
import { navigationData, navigationRecipe } from "@ryot-io/ryotql-recipes/navigation";
import { readAllPages } from "@ryot-io/ryotql/paging";
import { sha256Base64Url } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Context, DateTime, Effect, Layer, Schema } from "effect";

import { publishDerivedDataUpdated } from "#modules/live-updates/publish";
import { AccountAdmission } from "#modules/mutations/account-admission";
import { idempotencyIdentity, IdempotencyKeys } from "#modules/mutations/idempotency";
import { requireOpenSubmission } from "#modules/mutations/submission-window";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { OperationsService } from "#modules/plugins/operations/service";
import { RyotQLService } from "#modules/ryotql/service";
import { CurrentApplication } from "#platform/application";
import { DatabaseSession } from "#platform/db/session";
import { MessageRegistry } from "#platform/messages";

import { setupChange, type SetupChangeRecord } from "./changes";
import { destinations, visibleDestination } from "./destinations";
import { acceptsPreset, initialPresentation, pathValue, validPresets } from "./forms";
import { validPhoto } from "./journal-photos";
import type { PreviewSelection, SelectionProposal } from "./proposal";
import { ApplicationsRepository } from "./repository";
import { templateCommands } from "./templates";
import { JOURNAL_ID } from "./tracker-repository";
import {
	photoIds,
	restoreDesign,
	validAnswers,
	validDesign,
	validFields,
	validLocalDate,
} from "./tracker-values";

const stale = () =>
	new DbError({ code: "application-capture-stale", message: "Capture target changed" });
const journalLinks = (answers: TrackerAnswers) =>
	Object.values(answers).flatMap((value) =>
		typeof value === "object" && "kind" in value && value.kind === "links" ? value.entries : [],
	);
const conflict = () => new ApplicationConflict({ reason: { code: "application-stale" } });
const superseded = () => new ApplicationConflict({ reason: { code: "change-superseded" } });
const unavailable = () =>
	new ApplicationActionUnavailable({ reason: { code: "action-unavailable" } });

export class ApplicationsService extends Context.Service<ApplicationsService>()(
	"@ryot-io/kernel-backend/modules/applications/service/ApplicationsService",
	{
		make: Effect.gen(function* () {
			const repository = yield* ApplicationsRepository;
			const messages = yield* MessageRegistry;
			const database = yield* DatabaseSession;
			const keys = yield* IdempotencyKeys;
			const admission = yield* AccountAdmission;
			const plugins = yield* PluginRuntimeResolver;
			const queries = yield* RyotQLService;
			const operations = yield* OperationsService;

			const state = Effect.fnUntraced(function* (user: CurrentUserValue) {
				const id = yield* CurrentApplication;
				const current = yield* repository.defaultFor(user.id, id);
				if (id !== undefined && !current) {
					return yield* unavailable();
				}
				return {
					current,
					home: current?.home ?? [],
					revision: current?.revision ?? 0,
					applicationId: current?.id ?? user.id,
					latestChange: current ? setupChange(current.id, current.revision, current.change) : null,
				};
			});
			const catalogFor = Effect.fnUntraced(function* (user: CurrentUserValue) {
				const installed = yield* plugins.listPluginsAvailableToUser(user.id);
				const load = Effect.fnUntraced(function* (pages: Record<string, { after: string }>) {
					const response = yield* queries.executeForUser(
						user.id,
						user.preferences.contentLanguage,
						"kernel",
						{ pages, source: { kind: "inline", document: navigationRecipe.document } },
						"internal",
					);
					return yield* Effect.fromResult(navigationRecipe.decode(response));
				}, Effect.orDie);
				const first = yield* load({});
				const views = yield* readAllPages((after) =>
					after === undefined
						? Effect.succeed(first.savedViews)
						: Effect.map(load({ savedViews: { after } }), (page) => page.savedViews),
				).pipe(Effect.orDie);
				const collections = yield* readAllPages((after) =>
					after === undefined
						? Effect.succeed(first.collections)
						: Effect.map(load({ collections: { after } }), (page) => page.collections),
				).pipe(Effect.orDie);
				return {
					installed,
					definitions: yield* repository.list(user.id),
					data: navigationData(views.items, collections.items),
				};
			});
			const personalSettings: AppSettings = {
				start: "home",
				readOnly: false,
				name: "Personal",
				theme: "inherit",
			};
			const appDirectory = Effect.fnUntraced(function* (user: CurrentUserValue) {
				const rows = yield* repository.listApps(user.id);
				const personal = rows.find((row) => row.isDefault);
				const apps = [
					{
						...(personal?.settings ?? personalSettings),
						id: user.id,
						isDefault: true,
						revision: personal?.revision ?? 0,
					},
					...rows.flatMap((row) =>
						row.isDefault || !row.settings
							? []
							: [
									{
										...row.settings,
										...(row.origin ? { templateSource: row.origin.source } : {}),
										id: row.id,
										isDefault: false,
										revision: row.revision,
									},
								],
					),
				];
				return { apps };
			});
			const changeApp = (user: CurrentUserValue, input: AppChange) =>
				database.transaction(
					Effect.gen(function* () {
						yield* admission.admitAccount(user.id);
						yield* database.acquireUserWriteLock(user.id);
						const id =
							input.kind === "create"
								? "app-" + sha256Base64Url(stableStringify([user.id, input.id]))
								: input.id;
						const personal = id === user.id;
						const current = yield* repository.defaultFor(user.id, id);
						if (input.kind !== "create" && !current && !personal) {
							return yield* unavailable();
						}
						if (input.kind !== "create" && input.revision !== (current?.revision ?? 0)) {
							return yield* conflict();
						}
						if (input.kind === "remove") {
							if (personal) {
								return yield* unavailable();
							}
							yield* repository.removeApp(user.id, id);
						} else {
							const { settings } = input;
							if (personal && settings.readOnly) {
								return yield* unavailable();
							}
							let source = current;
							let selection = current?.selection ?? null;
							let pinnedActions = current?.pinnedActions ?? [];
							if (input.kind === "create") {
								if (current) {
									return yield* conflict();
								}
								if (input.copyFrom !== null && input.tracker !== null) {
									return yield* unavailable();
								}
								if (input.copyFrom !== null) {
									source = yield* repository.defaultFor(user.id, input.copyFrom);
									if (!source && input.copyFrom !== user.id) {
										return yield* unavailable();
									}
									selection = source?.selection ?? null;
									pinnedActions = source?.pinnedActions ?? [];
								} else {
									selection = [];
									if (input.tracker !== null) {
										const { catalog } = yield* arrangement(user);
										if (!catalog.some((d) => d.key === input.tracker && d.tracker)) {
											return yield* unavailable();
										}
										selection = [input.tracker];
										pinnedActions = selection;
									}
								}
								if (!(yield* repository.defaultFor(user.id))) {
									yield* repository.save({
										home: [],
										id: user.id,
										revision: 0,
										author: "owner",
										userId: user.id,
										isDefault: true,
										change: { kind: "created" },
									});
								}
							}
							yield* repository.save({
								id,
								settings,
								selection,
								pinnedActions,
								author: "owner",
								userId: user.id,
								isDefault: personal,
								home: source?.home ?? [],
								revision: (current?.revision ?? 0) + 1,
								pagePreferences: source?.pagePreferences ?? [],
								presentation: source?.presentation ?? initialPresentation,
								change: { kind: input.kind === "create" ? "created" : "settings" },
							});
						}
						yield* publishDerivedDataUpdated(user.id).pipe(
							Effect.provideService(DatabaseSession, database),
						);
						return { id };
					}),
				);
			const arrangement = Effect.fn("ApplicationsService.arrangement")(function* (
				user: CurrentUserValue,
				actor = "owner",
			) {
				const { current, revision, applicationId } = yield* state(user);
				const { data, installed, definitions } = yield* catalogFor(user);
				const visible = actor === "owner" ? definitions : yield* repository.list(user.id, actor);
				const selection =
					(actor === "owner"
						? current?.selection
						: current?.selection?.filter(visibleDestination(visible))) ?? null;
				const { active, catalog } = destinations(data, installed, selection, visible);
				return {
					active,
					catalog,
					revision,
					selection,
					applicationId,
					...(actor === "owner" ? { forms: current?.presentation.forms ?? [] } : {}),
					pinnedActions:
						current?.pinnedActions.filter(
							(key) => actor === "owner" || catalog.some((row) => row.key === key),
						) ?? [],
				};
			});

			const eraseNote = (user: CurrentUserValue, input: typeof EraseNote.Type) =>
				database.transaction(
					Effect.gen(function* () {
						yield* admission.admitAccount(user.id);
						yield* database.acquireUserWriteLock(user.id);
						const erased = yield* repository.eraseNote(user.id, input.key, input.revision);
						if (erased.length !== 1) {
							return yield* conflict();
						}
						return { erased: true } as const;
					}),
				);
			const updateNotes = (user: CurrentUserValue, input: PersonalNotes) =>
				database.transaction(
					Effect.gen(function* () {
						yield* admission.admitAccount(user.id);
						yield* plugins.lockCatalog([user.id]);
						yield* database.acquireUserWriteLock(user.id);
						const row = yield* repository.targetRow(user.id, input.target);
						if (!row) {
							return yield* unavailable();
						}
						const scope = input.target.kind === "item" ? row.itemScope : row.eventScope;
						const old = yield* repository.notes(user.id, row, input.target.kind);
						if (!old || !scope) {
							return yield* unavailable();
						}
						if (old.revision !== input.revision || old.recordRevision !== input.recordRevision) {
							return yield* conflict();
						}
						if (
							!validFields(input.fields, old.fields) ||
							!validAnswers(input, input.answers, old.answers)
						) {
							return yield* unavailable();
						}
						const followUp = input.followUp ?? null;
						if (
							followUp &&
							(input.target.kind !== "event" ||
								!input.fields.some(
									(f) =>
										(!f.retired ||
											(old.followUp?.fieldId === f.id &&
												old.followUp.optionId === followUp.optionId)) &&
										f.id === followUp.fieldId &&
										(f.kind === "choice" || f.kind === "multiple") &&
										f.options.some((o) => o.id === followUp.optionId),
								))
						) {
							return yield* unavailable();
						}
						const revision = old.revision + 1;
						const common = {
							scope,
							revision,
							userId: user.id,
							title: row.title,
							fields: input.fields,
							occurredAt: DateTime.toDateUtc(DateTime.makeUnsafe(row.sortTime)),
						};
						yield* repository.saveNote({ ...common, followUp, target: "", answers: {} });
						yield* repository.saveNote({
							...common,
							followUp: null,
							answers: input.answers,
							target: input.target.kind + ":" + input.target.id,
						});
						const saved = yield* repository.notes(user.id, row, input.target.kind);
						if (!saved) {
							return yield* unavailable();
						}
						return saved;
					}),
				);
			const listTrackers = (user: CurrentUserValue, actor?: string) =>
				repository.list(user.id, actor);
			const searchTrackers = Effect.fn("ApplicationsService.searchTrackers")(function* (
				user: CurrentUserValue,
				query: typeof TrackerSearch.Type,
			) {
				const selection = query.everywhere ? null : (yield* state(user)).current?.selection;
				const ids = selection?.filter((key) => key.startsWith("t:")).map((key) => key.slice(2));
				return { matches: yield* repository.searchRecords(user.id, ids, query.search) };
			});
			const fieldSets = Effect.fnUntraced(function* (user: CurrentUserValue, key: string) {
				const installed = yield* plugins.listPluginsAvailableToUser(user.id);
				const slug = key.slice(key.lastIndexOf(":") + 1);
				const plugin = installed.find((row) => key === "v:" + row.installationId + ":" + slug);
				const tracker = plugin?.manifest.client?.trackers?.[slug];
				if (!plugin || !tracker?.name || !tracker.search.length) {
					return yield* unavailable();
				}
				const targets = yield* repository.questionTargets(plugin.pluginRevisionId, tracker.search);
				const names = new Map<string, Pick<TrackerFieldSet, "kind" | "name" | "capture">>();
				for (const target of targets) {
					const scope = plugin.packageId + ":" + target.item;
					names.set(scope, { kind: "item", name: target.itemName });
					names.set(scope + ":" + target.event, {
						kind: "event",
						name: target.eventName,
						...(tracker.capture?.entitySchemaSlug === target.item &&
						tracker.capture.eventSchemaSlug === target.event
							? { capture: true }
							: {}),
					});
				}
				const rows = yield* repository.questionDefinitions(user.id, [...names.keys()]);
				const sets = Array.from(names, ([scope, target]) => {
					const row = rows.find((record) => record.scope === scope);
					return { ...target, scope, fields: row?.fields ?? [], revision: row?.revision ?? 0 };
				});
				return { sets, rows };
			});
			const trackerFields = (user: CurrentUserValue, query: typeof TrackerFieldsQuery.Type) =>
				fieldSets(user, query.key).pipe(Effect.map((result) => result.sets));
			const saveFields = Effect.fnUntraced(function* (
				user: CurrentUserValue,
				input: typeof UpdateTrackerFields.Type,
			) {
				const { sets, rows } = yield* fieldSets(user, input.key);
				const target = sets.find((row) => row.scope === input.scope);
				if (!target) {
					return yield* unavailable();
				}
				if (target.revision !== input.revision) {
					return yield* conflict();
				}
				if (!validFields(input.fields, target.fields)) {
					return yield* unavailable();
				}
				const previous = rows.find((row) => row.scope === input.scope);
				yield* repository.saveNote({
					target: "",
					answers: {},
					userId: user.id,
					scope: input.scope,
					fields: input.fields,
					title: previous?.title ?? "",
					revision: target.revision + 1,
					followUp: previous?.followUp ?? null,
					occurredAt: previous?.occurredAt ?? (yield* DateTime.nowAsDate),
				});
				return undefined;
			});
			const updateTrackerFields = (
				user: CurrentUserValue,
				input: typeof UpdateTrackerFields.Type,
			) =>
				database.transaction(
					Effect.gen(function* () {
						yield* admission.admitAccount(user.id);
						yield* plugins.lockCatalog([user.id]);
						yield* database.acquireUserWriteLock(user.id);
						yield* saveFields(user, input);
						yield* publishDerivedDataUpdated(user.id).pipe(
							Effect.provideService(DatabaseSession, database),
						);
						return yield* trackerFields(user, { key: input.key });
					}),
				);
			const uploadPhoto = Effect.fn("ApplicationsService.uploadPhoto")(function* (
				user: CurrentUserValue,
				input: typeof PhotoUpload.Type,
			) {
				if (!validPhoto(input)) {
					return yield* unavailable();
				}
				return yield* database.transaction(
					Effect.gen(function* () {
						yield* admission.admitAccount(user.id);
						yield* database.acquireUserWriteLock(user.id);
						yield* repository.expirePhotos(user.id);
						if (!(yield* repository.putPhoto(user.id, input)).length) {
							const old = yield* repository.getPhoto(user.id, input.id);
							if (
								old?.mime !== input.mime ||
								old.original !== input.original ||
								old.thumbnail !== input.thumbnail
							) {
								return yield* conflict();
							}
						}
						return { id: input.id };
					}),
				);
			});
			const photo = Effect.fnUntraced(function* (
				user: CurrentUserValue,
				query: typeof PhotoRead.Type,
			) {
				const row = yield* repository.getPhoto(user.id, query.id);
				if (!row) {
					return yield* unavailable();
				}
				return {
					data: row[query.size],
					mime: query.size === "original" ? row.mime : ("image/jpeg" as const),
				};
			});
			const trackerPage = Effect.fn("ApplicationsService.trackerPage")(function* (
				user: CurrentUserValue,
				query: typeof TrackerRead.Type,
			) {
				const definition = (yield* listTrackers(user)).find((row) => row.id === query.trackerId);
				if (!definition) {
					return yield* unavailable();
				}
				if (
					query.itemId &&
					(yield* repository.item(user.id, query.itemId))?.itemTypeId !== definition.itemTypeId
				) {
					return yield* unavailable();
				}
				const editing = query.entryId ? yield* repository.entry(user.id, query.entryId) : undefined;
				if (query.entryId && editing?.trackerId !== definition.id) {
					return yield* unavailable();
				}
				if (query.focusEntry) {
					const focus = yield* repository.entry(user.id, query.focusEntry);
					if (
						focus?.trackerId !== definition.id ||
						(query.itemId && query.itemId !== focus.itemId)
					) {
						return yield* unavailable();
					}
					return yield* repository.page(
						user.id,
						definition,
						{ itemId: focus.itemId, focusEntry: focus.id, trackerId: definition.id },
						undefined,
					);
				}
				return yield* repository.page(user.id, definition, query, editing);
			});

			const previewTracker = Effect.fn("ApplicationsService.previewTracker")(function* (
				user: CurrentUserValue,
				edit: TrackerEdit,
				actor: string,
				original?: typeof TrackerProposal.Type,
			) {
				const existing = yield* listTrackers(user);
				const { design, retired } = edit;
				const prior = existing.find((row) => row.id === design.id);
				const shared = existing.filter(
					(row) => row.id !== design.id && row.itemTypeId === design.itemTypeId,
				);
				if (actor !== "owner") {
					const visible = new Set((yield* listTrackers(user, actor)).map((row) => row.id));
					if ((prior && !visible.has(prior.id)) || shared.some((row) => !visible.has(row.id))) {
						return yield* conflict();
					}
				}
				if (
					actor !== "owner" &&
					prior &&
					stableStringify(prior) ===
						stableStringify({ ...design, retired, revision: edit.expectedRevision })
				) {
					return yield* conflict();
				}
				if (
					(!prior && (design.id === JOURNAL_ID || design.itemTypeId === JOURNAL_ID)) ||
					!validDesign(edit, existing)
				) {
					return yield* conflict();
				}
				const { revision, applicationId } = yield* state(user);
				const submittedAt = original?.submittedAt ?? (yield* DateTime.nowAsDate).toISOString();
				const idempotencyKey = sha256Base64Url(
					stableStringify({ edit, actor, revision, submittedAt, applicationId }),
				);
				let placement: typeof TrackerProposal.Type.placement = "unchanged";
				if (prior?.retired !== retired) {
					if (!retired) {
						placement = "add";
					} else if ((yield* arrangement(user)).active.includes("t:" + design.id)) {
						placement = "remove";
					}
				}
				const proposal = {
					edit,
					placement,
					submittedAt,
					idempotencyKey,
					expectedApplicationRevision: revision,
					sharedWith: shared.map((row) => row.name),
				};
				const fingerprint = sha256Base64Url(
					stableStringify({ actor, proposal, applicationId, userId: user.id }),
				);
				if (!original && actor !== "owner") {
					yield* repository.rememberDraft(user.id, actor, "tracker", fingerprint);
				}
				return { ...proposal, fingerprint };
			});
			const designAccess = Effect.fnUntraced(function* (user: CurrentUserValue, id: string) {
				const row = yield* repository.designAccess(user.id, id);
				if (!row) {
					return yield* unavailable();
				}
				return { grant: row.grant, revision: row.revision };
			});
			const setDesignAccess = (
				user: CurrentUserValue,
				{ grant, revision, trackerId, trackerRevision }: typeof SetDesignAccess.Type,
			) =>
				database.transaction(
					Effect.gen(function* () {
						yield* admission.admitAccount(user.id);
						yield* database.acquireUserWriteLock(user.id);
						const row = yield* repository.designAccess(user.id, trackerId);
						if (!row || (grant?.keyId && !(yield* repository.ownsKey(user.id, grant.keyId)))) {
							return yield* unavailable();
						}
						if (row.revision !== revision || row.definition.revision !== trackerRevision) {
							return yield* conflict();
						}
						yield* repository.setDesignAccess(user.id, trackerId, grant, revision + 1);
						return { grant, revision: revision + 1 };
					}),
				);
			const trackerAccess = Effect.fnUntraced(function* (user: CurrentUserValue, entryId: string) {
				const entry = yield* repository.entry(user.id, entryId);
				if (!entry) {
					return yield* unavailable();
				}
				return { grant: entry.grant, revision: entry.accessRevision };
			});
			const setTrackerAccess = (
				user: CurrentUserValue,
				{ grant, entryId, revision, entryRevision }: typeof SetTrackerAccess.Type,
			) =>
				database.transaction(
					Effect.gen(function* () {
						yield* admission.admitAccount(user.id);
						yield* database.acquireUserWriteLock(user.id);
						const entry = yield* repository.entry(user.id, entryId);
						if (!entry) {
							return yield* unavailable();
						}
						if (entry.accessRevision !== revision || entry.revision !== entryRevision) {
							return yield* conflict();
						}
						if (
							grant &&
							(grant.fieldIds.some((id) => {
								const v = entry.answers[id];
								return !Object.hasOwn(entry.answers, id) || (typeof v === "object" && "kind" in v);
							}) ||
								(grant.keyId !== null && !(yield* repository.ownsKey(user.id, grant.keyId))))
						) {
							return yield* unavailable();
						}
						yield* repository.setAccess(user.id, entryId, grant, revision + 1);
						return { grant, revision: revision + 1 };
					}),
				);
			const commitTracker = Effect.fnUntraced(function* (
				user: CurrentUserValue,
				body: typeof JournalNote.Type | typeof TrackerWrite.Type | typeof TrackerProposal.Type,
				actor: string,
			) {
				yield* requireOpenSubmission(body.submittedAt);
				const identity = idempotencyIdentity({
					userId: user.id,
					key: body.idempotencyKey,
					request: { body, actor },
					kind: "application:tracker",
				});
				return yield* database
					.transaction(
						keys.once(
							identity,
							TrackerResult,
							Effect.gen(function* () {
								yield* admission.admitAccount(user.id);
								yield* plugins.lockCatalog([user.id]);
								yield* database.acquireUserWriteLock(user.id);
								if ("edit" in body) {
									if (
										actor !== "owner" &&
										!(yield* repository.matchesDraft(user.id, actor, "tracker", body.fingerprint))
									) {
										return yield* conflict();
									}
									const checked = yield* previewTracker(user, body.edit, actor, body);
									if (stableStringify(checked) !== stableStringify(body)) {
										return yield* conflict();
									}
									const { design, retired, expectedRevision } = body.edit;
									const { home, current, revision, applicationId } = yield* state(user);
									const definitions = yield* listTrackers(user);
									const prior = definitions.find((row) => row.id === design.id);
									const next = { ...design, retired, revision: expectedRevision + 1 };
									const key = "t:" + design.id;
									let selection = current?.selection ?? null;
									if (body.placement !== "unchanged") {
										const { active } = yield* arrangement(user);
										const others = active.filter((value) => value !== key);
										selection = retired ? others : [...others, key];
										if (selection.length > 256) {
											return yield* unavailable();
										}
									}
									let grant: null | DesignGrant = null;
									if (actor === "assistant") {
										grant = { keyId: null };
									}
									if (actor.startsWith("key:")) {
										grant = { keyId: ApiKeyId.make(actor.slice(4)) };
									}
									let action: Extract<SetupChangeRecord, { kind: "tracker" }>["action"] = "create";
									if (prior) {
										action = "change";
										if (prior.retired !== retired) {
											action = retired ? "archive" : "restore";
										}
									}
									const change = {
										action,
										id: next.id,
										name: next.name,
										kind: "tracker",
										before: prior ?? null,
										revision: next.revision,
									} as const;
									yield* repository.define(user.id, next, grant);
									yield* repository.save({
										home,
										change,
										selection,
										author: actor,
										userId: user.id,
										id: applicationId,
										revision: revision + 1,
										isDefault: applicationId === user.id,
										pinnedActions: current?.pinnedActions ?? [],
										presentation: current?.presentation ?? initialPresentation,
									});
									yield* publishDerivedDataUpdated(user.id).pipe(
										Effect.provideService(DatabaseSession, database),
									);
									return {
										id: design.id,
										revision: next.revision,
										change: setupChange(applicationId, revision + 1, change),
									};
								}
								if ("note" in body) {
									const { applicationId } = yield* state(user);
									if (applicationId !== user.id || actor !== "owner") {
										return yield* unavailable();
									}
									const definitions = yield* listTrackers(user);
									const trackerId = JOURNAL_ID;
									const prior = definitions.find((d) => d.id === trackerId);
									if (
										prior &&
										(prior.retired ||
											prior.itemTypeId !== trackerId ||
											!prior.fields.some((f) => f.id === "note" && f.kind === "text" && !f.retired))
									) {
										return yield* unavailable();
									}
									if (!prior) {
										if (definitions.some((d) => d.itemTypeId === trackerId)) {
											return yield* unavailable();
										}
										yield* repository.define(
											user.id,
											{
												revision: 1,
												id: trackerId,
												retired: false,
												hintFieldId: null,
												itemTypeId: trackerId,
												name: body.journalName,
												itemName: body.dayName,
												entryName: body.noteName,
												fields: [
													{
														id: "note",
														options: [],
														kind: "text",
														maximum: null,
														retired: false,
														name: body.noteName,
													},
												],
											},
											null,
										);
									}
									const localDate = localDateOf(
										body.submittedAt,
										user.preferences.reportingTimeZone,
									);
									const itemId = trackerId + "-" + localDate;
									const day = yield* repository.item(user.id, itemId);
									if (day && day.itemTypeId !== trackerId) {
										return yield* conflict();
									}
									if (!day) {
										yield* repository.saveItem({
											id: itemId,
											revision: 1,
											userId: user.id,
											name: localDate,
											itemTypeId: trackerId,
										});
									}
									const id = body.idempotencyKey;
									if (yield* repository.entry(user.id, id)) {
										return yield* conflict();
									}
									yield* repository.saveEntry({
										id,
										itemId,
										trackerId,
										localDate,
										revision: 1,
										userId: user.id,
										itemTypeId: trackerId,
										answers: { note: body.note },
										createdAt: yield* DateTime.nowAsDate,
										occurredAt: DateTime.toDateUtc(DateTime.makeUnsafe(body.submittedAt)),
									});
									return { id, revision: 1, change: null };
								}
								const { change, trackerId, expectedRevision } = body;
								const definition = (yield* listTrackers(user)).find((row) => row.id === trackerId);
								if (!definition || definition.retired) {
									return yield* unavailable();
								}
								if (definition.revision !== expectedRevision) {
									return yield* conflict();
								}
								const { id } = change;
								const revision = change.revision + 1;
								const { itemTypeId } = definition;
								if (change.kind === "delete-entry") {
									const previous = yield* repository.entry(user.id, id);
									if (previous?.trackerId !== trackerId) {
										return yield* unavailable();
									}
									if (previous.revision !== change.revision) {
										return yield* conflict();
									}
									yield* repository.deleteEntry(user.id, id);
								} else if (change.kind === "entry") {
									const item = yield* repository.item(user.id, change.itemId);
									const previous = yield* repository.entry(user.id, id);
									if (
										item?.itemTypeId !== itemTypeId ||
										(previous && previous.trackerId !== trackerId)
									) {
										return yield* unavailable();
									}
									if ((previous?.revision ?? 0) !== change.revision) {
										return yield* conflict();
									}
									const answers = {
										...Object.fromEntries(
											definition.fields
												.filter(
													(field) =>
														field.retired && previous && Object.hasOwn(previous.answers, field.id),
												)
												.map((field) => [field.id, previous?.answers[field.id]]),
										),
										...change.answers,
									};
									if (
										!Schema.is(TrackerAnswers)(answers) ||
										!validLocalDate(change.localDate) ||
										!validAnswers(definition, answers, previous?.answers)
									) {
										return yield* unavailable();
									}
									if (change.presetId !== undefined) {
										const { current } = yield* state(user);
										const presets =
											current?.presentation.forms.find(
												(form) => form.key === "t:" + trackerId && form.scope === "entry",
											)?.presets ?? [];
										if (!acceptsPreset(presets, change.presetId, definition.fields, answers)) {
											return yield* conflict();
										}
									}
									const links = journalLinks(answers);
									const retained = journalLinks(previous?.answers ?? {});
									const added = links.filter(
										(l) => !retained.some((r) => r.key === l.key && r.title === l.title),
									);
									if (added.length && !(yield* repository.validLinks(user.id, id, added))) {
										return yield* unavailable();
									}
									yield* repository.saveEntry({
										id,
										answers,
										revision,
										trackerId,
										itemTypeId,
										userId: user.id,
										itemId: change.itemId,
										localDate: change.localDate ?? previous?.localDate ?? null,
										createdAt: previous?.createdAt ?? (yield* DateTime.nowAsDate),
										occurredAt: DateTime.toDateUtc(DateTime.makeUnsafe(change.occurredAt)),
									});
									if (!(yield* repository.attachPhotos(user.id, id, photoIds(answers)))) {
										return yield* unavailable();
									}
								} else {
									const previous = yield* repository.item(user.id, id);
									if (previous && previous.itemTypeId !== itemTypeId) {
										return yield* unavailable();
									}
									if ((previous?.revision ?? 0) !== change.revision) {
										return yield* conflict();
									}
									if (change.kind === "merge") {
										const target = yield* repository.item(user.id, change.into);
										if (
											!previous ||
											!target ||
											target.id === id ||
											target.itemTypeId !== itemTypeId
										) {
											return yield* unavailable();
										}
										if (target.revision !== change.intoRevision) {
											return yield* conflict();
										}
										yield* repository.merge(user.id, id, target.id);
										yield* repository.saveItem({
											...target,
											userId: user.id,
											revision: target.revision + 1,
										});
										return { change: null, id: target.id, revision: target.revision + 1 };
									}
									yield* repository.saveItem({
										id,
										revision,
										itemTypeId,
										userId: user.id,
										name: change.name,
									});
								}
								return { id, revision, change: null };
							}),
						),
					)
					.pipe(
						Effect.catchTag(
							"IdempotencyConflict",
							() => new ApplicationConflict({ reason: { code: "submission-key-conflict" } }),
						),
					);
			});
			const pagePreference = Effect.fn("ApplicationsService.pagePreference")(function* (
				user: CurrentUserValue,
				href: string,
			) {
				const { current } = yield* state(user);
				const { data, installed } = yield* catalogFor(user);
				const { catalog } = destinations(data, installed, null);
				const target = catalog.find((row) => row.kind === "view" && row.href === href);
				if (!target) {
					return null;
				}
				return (
					current?.pagePreferences.find((item) => item.key === target.key) ?? {
						sort: null,
						layout: null,
						key: target.key,
					}
				);
			});
			const updatePagePreference = Effect.fn("ApplicationsService.updatePagePreference")(function* (
				user: CurrentUserValue,
				update: typeof UpdatePagePreference.Type,
			) {
				return yield* database.transaction(
					Effect.gen(function* () {
						yield* admission.admitAccount(user.id);
						yield* plugins.lockCatalog([user.id]);
						yield* database.acquireUserWriteLock(user.id);
						const { current, applicationId } = yield* state(user);
						const { data, installed } = yield* catalogFor(user);
						const { catalog } = destinations(data, installed, null);
						if (!catalog.some((row) => row.kind === "view" && row.key === update.key)) {
							return yield* unavailable();
						}
						const previous = current?.pagePreferences ?? [];
						const found = previous.find((item) => item.key === update.key);
						const next = { sort: null, layout: null, ...found, ...update };
						const kept = previous.filter((item) => item.key !== update.key);
						if (next.sort !== null || next.layout !== null) {
							kept.push(next);
						}
						if (current) {
							yield* repository.savePreferences(applicationId, user.id, kept);
						} else if (kept.length) {
							yield* repository.save({
								home: [],
								revision: 0,
								author: "owner",
								userId: user.id,
								id: applicationId,
								pagePreferences: kept,
								change: { kind: "created" },
								isDefault: applicationId === user.id,
							});
						}
						return next;
					}),
				);
			});
			const journal = Effect.fn("ApplicationsService.journal")(function* (user: CurrentUserValue) {
				const { current, applicationId } = yield* state(user);
				if (applicationId !== user.id) {
					return yield* unavailable();
				}
				const { data, installed, definitions } = yield* catalogFor(user);
				const { active, catalog } = destinations(
					data,
					installed,
					current?.selection ?? null,
					definitions,
				);
				const selected = catalog.filter((row) => row.tracker && active.includes(row.key));
				return yield* repository.journalMoments(
					user.id,
					new Map([
						...selected.flatMap((row) =>
							row.search.map((slug) => [row.packageId + ":" + slug, row.name] as const),
						),
						...definitions.map((row) => ["t:" + row.id, row.name] as const),
					]),
					[
						...new Set([
							...selected.filter((row) => row.kind === "tracker").map((row) => row.slug),
							...definitions.filter((d) => d.id === JOURNAL_ID && !d.retired).map((d) => d.id),
						]),
					],
					user.preferences.reportingTimeZone,
				);
			});
			const get = Effect.fn("ApplicationsService.get")(function* (user: CurrentUserValue) {
				const { current, ...home } = yield* state(user);
				const available = yield* plugins.listOperationsAvailableToUser(
					user.id,
					current?.selection != null,
				);
				const actions = available.flatMap(({ plugin, trackers, operation }) => {
					if (operation.auth !== "user" || !operation.numericAction) {
						return [];
					}
					const selection = current?.selection;
					if (selection) {
						const contributors = Object.entries(trackers ?? {}).filter(
							([, tracker]) => tracker.action === operation.slug,
						);
						const pinned = home.home.some(
							({ action }) =>
								action.installationId === plugin.installationId &&
								action.operationSlug === operation.slug,
						);
						if (
							!pinned &&
							contributors.length &&
							!contributors.some(([slug]) =>
								selection.includes("v:" + plugin.installationId + ":" + slug),
							)
						) {
							return [];
						}
					}
					return [
						{
							title: stampNamespace(plugin.id, operation.numericAction.title),
							action: {
								packageId: plugin.packageId,
								operationSlug: operation.slug,
								installationId: plugin.installationId,
							},
						},
					];
				});
				return { ...home, actions } satisfies typeof ApplicationHome.Type;
			});
			const resolve = Effect.fnUntraced(function* (
				user: CurrentUserValue,
				action: ApplicationActionReference,
			) {
				const selected = yield* plugins.resolveUserPackage(user.id, action.packageId);
				if (selected.kind !== "effective") {
					return yield* unavailable();
				}
				const resolved = yield* plugins.findOperationAvailableToUser({
					userId: user.id,
					pluginId: selected.pluginId,
					operationSlug: action.operationSlug,
				});
				if (
					resolved?.operation.auth !== "user" ||
					!resolved.operation.numericAction ||
					resolved.plugin.installationId !== action.installationId
				) {
					return yield* unavailable();
				}
				return { plugin: resolved.plugin, definition: resolved.operation.numericAction };
			});
			const actionOptions = Effect.fn("ApplicationsService.actionOptions")(function* (
				user: CurrentUserValue,
				action: ApplicationActionReference,
				authorization: Pick<AuthorizationContext, "accessClass">,
			) {
				const { plugin, definition } = yield* resolve(user, action);
				const page = Effect.fnUntraced(function* (after: string | undefined) {
					const { data } = yield* queries
						.executeForPluginAudience(
							user,
							{
								pages: { [definition.rows]: { limit: 100, ...(after ? { after } : {}) } },
								source: {
									kind: "plugin",
									scope: plugin.scope,
									query: definition.query,
									packageId: plugin.packageId,
								},
							},
							authorization,
							{
								pluginId: PluginId.make(plugin.id),
								pluginRevisionId: PluginRevisionId.make(plugin.pluginRevisionId),
							},
						)
						.pipe(
							Effect.mapError((error) =>
								error._tag === "EntitlementRequired" ? error : unavailable(),
							),
						);
					const result = data[definition.rows];
					if (result?.type !== "rows") {
						return yield* unavailable();
					}
					return result;
				});
				const { items, hasMore } = yield* readAllPages(page, { maxItems: 4096 }).pipe(
					Effect.mapError(unavailable),
				);
				if (hasMore) {
					return yield* unavailable();
				}
				const options = yield* Schema.decodeUnknownEffect(Schema.Array(NumericActionOption), {
					onExcessProperty: "ignore",
				})(items).pipe(Effect.mapError(unavailable));
				return {
					options,
					pin: {
						revisionId: plugin.pluginRevisionId,
						configRevisionId: plugin.pluginConfigRevisionId,
					},
				};
			});
			const captureTarget = Effect.fnUntraced(function* (
				user: CurrentUserValue,
				request: typeof CaptureRequest.Type,
			) {
				const plugin = (yield* plugins.listPluginsAvailableToUser(user.id)).find(
					(row) => row.packageId === request.packageId,
				);
				if (!plugin) {
					return null;
				}
				for (const [slug, tracker] of Object.entries(plugin.manifest.client?.trackers ?? {})) {
					const capture = tracker.capture;
					if (!capture || capture.operationSlug !== request.operationSlug) {
						continue;
					}
					if (
						capture.condition &&
						pathValue(request.input, capture.condition.path) !== capture.condition.value
					) {
						continue;
					}
					const id = pathValue(request.input, capture.entityPath);
					if (!id) {
						continue;
					}
					const [item] = yield* repository.captureItem(
						user.id,
						plugin.id,
						capture.entitySchemaSlug,
						id,
					);
					if (!item) {
						continue;
					}
					const key = "v:" + plugin.installationId + ":" + slug;
					const scope =
						plugin.packageId + ":" + capture.entitySchemaSlug + ":" + capture.eventSchemaSlug;
					return { id, key, scope, title: item.title };
				}
				return null;
			});
			const captureForm = Effect.fnUntraced(function* (
				user: CurrentUserValue,
				request: typeof CaptureRequest.Type,
			) {
				const target = yield* captureTarget(user, request);
				if (!target) {
					return null;
				}
				const { key, scope, title } = target;
				const [definition] = yield* repository.questionDefinitions(user.id, [scope]);
				if (!definition?.fields.some((field) => !field.retired)) {
					return null;
				}
				const { current } = yield* state(user);
				const presets =
					current?.presentation.forms.find((form) => form.key === key && form.scope === scope)
						?.presets ?? [];
				return {
					key,
					scope,
					title,
					presets,
					fields: definition.fields,
					revision: definition.revision,
				};
			});
			const captureParticipant = (
				user: CurrentUserValue,
				request: typeof CaptureRequest.Type,
				capture: CaptureAnswers,
			) => ({
				fingerprint: sha256Base64Url(stableStringify(capture)),
				save: Effect.fnUntraced(function* (committed: CommittedChanges) {
					const event = committed.events[0];
					if (!event || committed.events.length !== 1) {
						return yield* stale();
					}
					const target = yield* captureTarget(user, request);
					if (!target || target.scope !== capture.scope || target.key !== capture.key) {
						return yield* stale();
					}
					const row = yield* repository.targetRow(user.id, { kind: "event", id: event.eventId });
					if (
						!row ||
						row.source === "calculated" ||
						row.itemId !== target.id ||
						row.eventScope !== capture.scope
					) {
						return yield* stale();
					}
					const [definition] = yield* repository.questionDefinitions(user.id, [capture.scope]);
					if (
						!definition ||
						definition.revision !== capture.revision ||
						!validAnswers(definition, capture.answers)
					) {
						return yield* stale();
					}
					const { current } = yield* state(user).pipe(
						Effect.catchTag("ApplicationActionUnavailable", () => Effect.fail(stale())),
					);
					const presets =
						current?.presentation.forms.find(
							(form) => form.key === capture.key && form.scope === capture.scope,
						)?.presets ?? [];
					if (!acceptsPreset(presets, capture.presetId, definition.fields, capture.answers)) {
						return yield* stale();
					}
					if (Object.keys(capture.answers).length) {
						yield* repository.saveNote({
							followUp: null,
							userId: user.id,
							title: row.title,
							scope: capture.scope,
							answers: capture.answers,
							fields: definition.fields,
							revision: definition.revision,
							target: "event:" + event.eventId,
							occurredAt: DateTime.toDateUtc(DateTime.makeUnsafe(row.sortTime)),
						});
					}
					return yield* Effect.void;
				}),
			});
			type OperationCredential = Pick<
				Parameters<OperationsService["Service"]["invoke"]>[0],
				"headers" | "credentialTarget"
			>;
			const captureOperation = Effect.fnUntraced(function* (
				user: CurrentUserValue,
				body: typeof CaptureOperation.Type,
				credential: OperationCredential,
			) {
				yield* requireOpenSubmission(body.submittedAt);
				const { input, capture, ...rest } = body;
				return yield* operations
					.invoke({
						...credential,
						...rest,
						payload: input,
						participant: captureParticipant(user, body, capture),
					})
					.pipe(
						Effect.catchIf(
							(e) => e instanceof DbError && e.code === "application-capture-stale",
							() => Effect.fail(conflict()),
						),
					);
			});
			const invokeAction = Effect.fn("ApplicationsService.invokeAction")(function* (
				user: CurrentUserValue,
				{ pin, action, capture, idempotencyKey, ...input }: typeof InvokeApplicationAction.Type,
				credential: OperationCredential,
			) {
				yield* requireOpenSubmission(input.submittedAt);
				const { plugin } = yield* resolve(user, action);
				if (
					pin.revisionId !== plugin.pluginRevisionId ||
					pin.configRevisionId !== plugin.pluginConfigRevisionId
				) {
					return yield* unavailable();
				}
				return yield* operations
					.invoke({
						...credential,
						idempotencyKey,
						packageId: action.packageId,
						submittedAt: input.submittedAt,
						operationSlug: action.operationSlug,
						payload: { ...input, submissionId: idempotencyKey },
						sourcePin: { ...pin, installationId: action.installationId },
						...(capture
							? {
									participant: captureParticipant(
										user,
										{
											packageId: action.packageId,
											operationSlug: action.operationSlug,
											input: { optionId: input.optionId },
										},
										capture,
									),
								}
							: {}),
					})
					.pipe(
						Effect.catchIf(
							(e) => e instanceof DbError && e.code === "application-capture-stale",
							() => Effect.fail(conflict()),
						),
					);
			});
			const preview = Effect.fn("ApplicationsService.preview")(function* (
				user: CurrentUserValue,
				input: typeof PreviewSelection.Type,
				submittedAt: string,
				actor: string,
				verifying = false,
			) {
				const { current, revision, applicationId } = yield* state(user);
				const { data, installed, definitions: all } = yield* catalogFor(user);
				const definitions = yield* repository.list(user.id, actor);
				const visible = visibleDestination(definitions);
				const isPrivate = (key: string) => !visible(key);
				const {
					active: full,
					catalog: fullCatalog,
					defaults: fullDefaults,
				} = destinations(data, installed, current?.selection ?? null, all);
				const catalog = fullCatalog.filter((row) => visible(row.key));
				const defaults = fullDefaults.filter(visible);
				const active = full.filter(visible);
				const { selection } = input;
				let stored = selection;
				if (selection === null) {
					if (
						stableStringify(fullDefaults.filter(isPrivate)) !==
						stableStringify(full.filter(isPrivate))
					) {
						return yield* unavailable();
					}
				} else {
					const merged = [...selection];
					for (const [index, key] of full.entries()) {
						if (isPrivate(key)) {
							merged.splice(index, 0, key);
						}
					}
					if (merged.length > 256) {
						return yield* unavailable();
					}
					stored = merged;
				}
				const next = selection ?? defaults;
				const entries = new Map(catalog.map((row) => [row.key, row]));
				const targets = [...new Set([...active, ...next])].map((key) => entries.get(key));
				if (targets.some((target) => !target)) {
					return yield* unavailable();
				}
				const render = yield* messages.modelRenderer(installed.map((plugin) => plugin.id));
				const names = new Map(catalog.map((row) => [row.key, formatDisplayText(render, row.name)]));
				const label = (key: string) => names.get(key) ?? "";
				const fingerprint = sha256Base64Url(
					stableStringify({
						actor,
						active,
						stored,
						targets,
						revision,
						selection,
						submittedAt,
						applicationId,
						userId: user.id,
					}),
				);
				if (!verifying) {
					yield* repository.rememberDraft(user.id, actor, "navigation", fingerprint);
				}
				return {
					stored,
					proposal: {
						selection,
						submittedAt,
						fingerprint,
						after: next.map(label),
						before: active.map(label),
						expectedRevision: revision,
						added: next.filter((key) => !active.includes(key)).map(label),
						removed: active.filter((key) => !next.includes(key)).map(label),
					} satisfies SelectionProposal,
				};
			});
			const customizationOptions = Effect.fnUntraced(function* (
				user: CurrentUserValue,
				actor: string,
				authorization: Pick<AuthorizationContext, "accessClass">,
			) {
				const { actions } = yield* get(user);
				const { active, catalog, pinnedActions } = yield* arrangement(user, actor);
				const choices = yield* Effect.forEach(actions, ({ title, action }) =>
					actionOptions(user, action, authorization).pipe(
						Effect.map(({ options }) => ({ title, action, options })),
						Effect.orElseSucceed(() => ({ title, action, options: [] })),
					),
				);
				const targets = yield* Effect.forEach(
					catalog.filter((row) => row.kind === "view" && row.tracker?.fields),
					(row) =>
						trackerFields(user, { key: row.key }).pipe(
							Effect.map((sets) => ({
								key: row.key,
								title: row.name,
								targets: sets.map(({ name, kind, scope, capture }) => ({
									name,
									kind,
									scope,
									forms: !!capture,
								})),
							})),
						),
				);
				return yield* messages.valueForModel({ active, targets, pinnedActions, actions: choices });
			});
			const prepareCustomization = Effect.fnUntraced(function* (
				user: CurrentUserValue,
				actor: string,
				authorization: Pick<AuthorizationContext, "accessClass">,
				change: Customization,
				submittedAt: string,
			) {
				const { home, current, revision, applicationId } = yield* state(user);
				const { active, catalog } = yield* arrangement(user, actor);
				const render = yield* messages.modelRenderer(
					(yield* plugins.listPluginsAvailableToUser(user.id)).map((plugin) => plugin.id),
				);
				const names = new Map(catalog.map((row) => [row.key, formatDisplayText(render, row.name)]));
				let title = "";
				let unit: null | string = null;
				let fieldRevision = 0;
				let patch: Partial<
					typeof EditForms.Type & typeof PinAction.Type & typeof ReplaceApplicationHome.Type
				> = {};
				let addition: undefined | typeof UpdateTrackerFields.Type;
				if (change.kind === "shortcut") {
					const { action, remove, optionId, presetId } = change;
					const { options } = yield* actionOptions(user, action, authorization);
					const option = options.find((item) => item.id === optionId);
					if (!option) {
						return yield* unavailable();
					}
					title = option.name;
					unit = option.unit;
					const same = (item: ApplicationShortcut) =>
						item.optionId === optionId &&
						item.presetId === presetId &&
						stableStringify(item.action) === stableStringify(action);
					if (
						remove !== home.some(same) ||
						(!remove && home.length >= APPLICATION_SHORTCUT_LIMIT)
					) {
						return yield* conflict();
					}
					if (presetId) {
						const form = yield* captureForm(user, {
							input: { optionId },
							packageId: action.packageId,
							operationSlug: action.operationSlug,
						});
						const preset = form?.presets.find((row) => row.id === presetId);
						if (!preset?.name) {
							return yield* unavailable();
						}
						title = formattersFor(SOURCE_LOCALE).list().format([title, preset.name]);
					}
					const id = sha256Base64Url(stableStringify({ actor, change, revision, submittedAt }));
					patch = {
						home: remove
							? home.filter((item) => !same(item))
							: [...home, { id, action, optionId, ...(presetId ? { presetId } : {}) }],
					};
				} else {
					const { key } = change;
					if (!catalog.some((row) => row.key === key && row.tracker)) {
						return yield* unavailable();
					}
					title = names.get(key) ?? "";
					if (change.kind === "pin") {
						if (!active.includes(key) || !!current?.pinnedActions.includes(key) === change.pinned) {
							return yield* unavailable();
						}
						patch = { key, pinned: change.pinned };
					} else {
						const { scope, fields } = change;
						const target = key.startsWith("t:")
							? undefined
							: (yield* trackerFields(user, { key })).find((row) => row.scope === scope);
						if (target) {
							fieldRevision = target.revision;
							title = formattersFor(SOURCE_LOCALE)
								.list()
								.format([title, formatDisplayText(render, target.name)]);
						}
						if (change.kind === "fields") {
							if (
								!target ||
								fields.some(
									(field) =>
										field.retired ||
										target.fields.some(
											(row) => !row.retired && row.name.toLowerCase() === field.name.toLowerCase(),
										),
								)
							) {
								return yield* unavailable();
							}
							const combined = [...target.fields, ...fields];
							if (combined.length > 32 || !validFields(combined, target.fields)) {
								return yield* unavailable();
							}
							addition = { key, scope, fields: combined, revision: target.revision };
						} else {
							const design =
								scope === "entry"
									? (yield* listTrackers(user, actor)).find(
											(row) => "t:" + row.id === key && !row.retired,
										)
									: undefined;
							const available = design?.fields ?? (target?.capture ? target.fields : undefined);
							if (
								!available ||
								stableStringify(fields) !==
									stableStringify(available.filter((field) => !field.retired))
							) {
								return yield* unavailable();
							}
							fieldRevision = design?.revision ?? fieldRevision;
							const prior =
								current?.presentation.forms.find((row) => row.key === key && row.scope === scope)
									?.presets ?? [];
							const presets = prior.filter((row) => row.id !== change.preset.id);
							if (
								change.remove &&
								!prior.some((row) => stableStringify(row) === stableStringify(change.preset))
							) {
								return yield* unavailable();
							}
							if (!change.remove) {
								presets.push(change.preset);
							}
							if (presets.length > 8 || !validPresets(fields, presets)) {
								return yield* unavailable();
							}
							patch = { key, scope, presets };
						}
					}
				}
				const review = { unit, title, change, submittedAt, expectedRevision: revision };
				const fingerprint = sha256Base64Url(
					stableStringify({ actor, review, fieldRevision, applicationId, userId: user.id }),
				);
				return {
					patch,
					addition,
					proposal: { ...review, fingerprint } satisfies CustomizationProposal,
				};
			});
			const previewCustomization = Effect.fnUntraced(function* (
				user: CurrentUserValue,
				actor: string,
				authorization: Pick<AuthorizationContext, "accessClass">,
				change: Customization,
			) {
				const { proposal } = yield* prepareCustomization(
					user,
					actor,
					authorization,
					change,
					(yield* DateTime.nowAsDate).toISOString(),
				);
				yield* repository.rememberDraft(user.id, actor, "customize", proposal.fingerprint);
				return proposal;
			});
			const edit = Effect.fnUntraced(function* (
				user: CurrentUserValue,
				request:
					| typeof PinAction.Type
					| typeof EditForms.Type
					| typeof ReplaceApplicationHome.Type
					| typeof ReplaceApplicationSelection.Type
					| Pick<
							typeof ReplaceApplicationHome.Type,
							"submittedAt" | "idempotencyKey" | "expectedRevision"
					  >,
				proposal?: SelectionProposal,
				actor?: string,
				custom?: {
					review: CustomizationProposal;
					authorization: Pick<AuthorizationContext, "accessClass">;
				},
			) {
				const author = actor ?? "owner";
				yield* requireOpenSubmission(request.submittedAt);
				const identity = idempotencyIdentity({
					userId: user.id,
					kind: "application:edit",
					key: request.idempotencyKey,
					request: {
						request,
						proposal,
						actor: author,
						review: custom?.review,
						app: yield* CurrentApplication,
					},
				});
				return yield* database
					.transaction(
						keys.once(
							identity,
							ApplicationHomeState,
							Effect.gen(function* () {
								yield* admission.admitAccount(user.id);
								yield* plugins.lockCatalog([user.id]);
								yield* database.acquireUserWriteLock(user.id);
								const { home, current, revision, applicationId } = yield* state(user);

								let body: typeof request = request;
								let added: null | Extract<SetupChangeRecord, { kind: "fields" }> = null;
								if (custom) {
									const { review, authorization } = custom;
									if (
										author === "owner" ||
										!(yield* repository.matchesDraft(
											user.id,
											author,
											"customize",
											review.fingerprint,
										))
									) {
										return yield* conflict();
									}
									const checked = yield* prepareCustomization(
										user,
										author,
										authorization,
										review.change,
										review.submittedAt,
									);
									if (stableStringify(checked.proposal) !== stableStringify(review)) {
										return yield* conflict();
									}
									if (checked.addition && review.change.kind === "fields") {
										yield* saveFields(user, checked.addition);
										added = {
											kind: "fields",
											name: review.title,
											key: review.change.key,
											scope: review.change.scope,
											ids: review.change.fields.map((field) => field.id),
										};
										body = { ...request, home };
									} else {
										body = { ...request, ...checked.patch };
									}
								}
								if (revision !== body.expectedRevision) {
									return yield* conflict();
								}
								if (proposal) {
									if (
										author === "owner" ||
										!(yield* repository.matchesDraft(
											user.id,
											author,
											"navigation",
											proposal.fingerprint,
										))
									) {
										return yield* conflict();
									}
									const checked = yield* preview(user, proposal, body.submittedAt, author, true);
									if (stableStringify(checked.proposal) !== stableStringify(proposal)) {
										return yield* conflict();
									}
									if ("selection" in body) {
										body = { ...body, selection: checked.stored };
									}
								}
								const nameOf = Effect.fnUntraced(function* (key: string) {
									const { catalog } = yield* arrangement(user);
									return catalog.find((row) => row.key === key)?.name ?? "";
								});
								const pins = current?.pinnedActions ?? [];
								let pinnedActions = pins;
								let change: SetupChangeRecord = added ?? { kind: "shortcuts" };
								if ("pinned" in body) {
									const others = pins.filter((key) => key !== body.key);
									if (body.pinned) {
										const { active, catalog } = yield* arrangement(user);
										if (
											!active.includes(body.key) ||
											!catalog.some((row) => row.key === body.key && row.tracker) ||
											others.length >= 256
										) {
											return yield* unavailable();
										}
									} else if (others.length === pins.length) {
										return yield* unavailable();
									}
									pinnedActions = body.pinned ? [...others, body.key] : others;
									change = { kind: "pin", pinned: body.pinned, name: yield* nameOf(body.key) };
								}
								const priorPresentation = current?.presentation ?? initialPresentation;
								let presentation: Presentation = priorPresentation;
								if ("presets" in body) {
									const { key, scope, presets } = body;
									const fields = key.startsWith("t:")
										? (yield* listTrackers(user)).find(
												(row) => !row.retired && "t:" + row.id === key && scope === "entry",
											)?.fields
										: (yield* trackerFields(user, { key })).find(
												(row) => row.capture && row.scope === scope,
											)?.fields;
									if (!fields || !validPresets(fields, presets)) {
										return yield* unavailable();
									}
									const forms = priorPresentation.forms.filter(
										(form) => form.key !== key || form.scope !== scope,
									);
									if (presets.length) {
										forms.push({ key, scope, presets });
									}
									if (forms.length > 256) {
										return yield* unavailable();
									}
									presentation = { ...priorPresentation, forms };
									change = { kind: "form", name: yield* nameOf(key) };
								}
								const next = "home" in body ? body.home : home;
								if ("home" in body) {
									yield* Effect.forEach(
										next.filter(
											(shortcut) =>
												!home.some(
													(old) =>
														old.id === shortcut.id &&
														old.action.installationId === shortcut.action.installationId &&
														old.action.operationSlug === shortcut.action.operationSlug &&
														old.action.packageId === shortcut.action.packageId &&
														old.optionId === shortcut.optionId,
												),
										),
										(shortcut) => resolve(user, shortcut.action),
										{ discard: true },
									);
								}
								let selection = current?.selection ?? null;
								if ("selection" in body) {
									selection = body.selection;
									change = { kind: "navigation" };
								}
								if (!proposal && "selection" in body && selection) {
									const { catalog } = yield* arrangement(user);
									const allowed = new Set([
										...catalog.map((row) => row.key),
										...(current?.selection ?? []),
									]);
									if (selection.some((key) => !allowed.has(key))) {
										return yield* unavailable();
									}
								}

								yield* repository.save({
									change,
									author,
									selection,
									home: next,
									presentation,
									pinnedActions,
									userId: user.id,
									id: applicationId,
									revision: revision + 1,
									isDefault: applicationId === user.id,
								});
								yield* publishDerivedDataUpdated(user.id).pipe(
									Effect.provideService(DatabaseSession, database),
								);
								return {
									home: next,
									applicationId,
									revision: revision + 1,
									latestChange: setupChange(applicationId, revision + 1, change),
								};
							}),
						),
					)
					.pipe(
						Effect.catchTag(
							"IdempotencyConflict",
							() => new ApplicationConflict({ reason: { code: "submission-key-conflict" } }),
						),
					);
			});
			const latestChange = Effect.fnUntraced(function* (user: CurrentUserValue, actor: string) {
				const { current } = yield* state(user);
				return current?.author === actor
					? setupChange(current.id, current.revision, current.change)
					: null;
			});
			const revertChange = (
				user: CurrentUserValue,
				input: RevertSetupChange,
				actor = "owner",
				description?: Message,
			) =>
				Effect.gen(function* () {
					yield* requireOpenSubmission(input.submittedAt);
					const identity = idempotencyIdentity({
						userId: user.id,
						key: input.idempotencyKey,
						request: { actor, input },
						kind: "application:revert",
					});
					return yield* database
						.transaction(
							keys.once(
								identity,
								ApplicationHomeState,
								Effect.gen(function* () {
									yield* admission.admitAccount(user.id);
									yield* plugins.lockCatalog([user.id]);
									yield* database.acquireUserWriteLock(user.id);
									const { revision, applicationId } = input;
									const current = yield* repository.defaultFor(user.id, applicationId);
									if (!current || current.settings?.readOnly) {
										return yield* unavailable();
									}
									const { change } = current;
									const latest = setupChange(applicationId, revision, change);
									if (
										!latest ||
										current.revision !== revision ||
										(description !== undefined &&
											stableStringify(description) !== stableStringify(latest.description))
									) {
										return yield* superseded();
									}
									if (
										actor !== "owner" &&
										(current.author !== actor ||
											(change.kind === "tracker" &&
												!(yield* listTrackers(user, actor)).some((row) => row.id === change.id)))
									) {
										return yield* unavailable();
									}
									const isDefault = applicationId === user.id;
									const before =
										(yield* repository.revisionAt(applicationId, revision - 1)) ??
										(isDefault
											? {
													home: [],
													selection: null,
													pinnedActions: [],
													presentation: initialPresentation,
												}
											: null);
									if (!before) {
										return yield* superseded();
									}
									if (change.kind === "tracker") {
										const access = yield* repository.designAccess(user.id, change.id);
										const design = access?.definition;
										if (!design || design.revision !== change.revision) {
											return yield* superseded();
										}
										yield* repository.define(
											user.id,
											restoreDesign(design, change.before),
											actor !== "owner" && change.before ? access.grant : null,
										);
									}
									if (change.kind === "fields") {
										const { key, ids, scope } = change;
										const target = (yield* trackerFields(user, { key })).find(
											(row) => row.scope === scope,
										);
										if (!target) {
											return yield* superseded();
										}
										yield* saveFields(user, {
											key,
											scope,
											revision: target.revision,
											fields: target.fields.map((field) =>
												ids.includes(field.id)
													? Object.assign({}, field, { retired: true })
													: field,
											),
										});
									}
									yield* repository.save({
										...before,
										isDefault,
										author: actor,
										userId: user.id,
										id: applicationId,
										revision: revision + 1,
										change: { of: revision, kind: "revert" },
										...(change.kind === "tracker" && change.origin !== undefined
											? { origin: change.origin }
											: {}),
									});
									yield* publishDerivedDataUpdated(user.id).pipe(
										Effect.provideService(DatabaseSession, database),
									);
									return {
										applicationId,
										home: before.home,
										latestChange: null,
										revision: revision + 1,
									};
								}),
							),
						)
						.pipe(
							Effect.catchTag(
								"IdempotencyConflict",
								() => new ApplicationConflict({ reason: { code: "submission-key-conflict" } }),
							),
						);
				});
			return {
				get,
				edit,
				photo,
				preview,
				journal,
				eraseNote,
				changeApp,
				arrangement,
				uploadPhoto,
				trackerPage,
				updateNotes,
				captureForm,
				revertChange,
				latestChange,
				invokeAction,
				designAccess,
				...templateCommands(database, repository, admission),
				appDirectory,
				trackerFields,
				actionOptions,
				commitTracker,
				trackerAccess,
				searchTrackers,
				pagePreference,
				previewTracker,
				setDesignAccess,
				captureOperation,
				setTrackerAccess,
				updateTrackerFields,
				customizationOptions,
				previewCustomization,
				updatePagePreference,
				trackers: listTrackers,
				weeks: repository.weeks,
				history: repository.history,
				sharedAnswers: repository.sharedAnswers,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
