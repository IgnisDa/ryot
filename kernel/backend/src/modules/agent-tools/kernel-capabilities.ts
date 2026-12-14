import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import {
	badRequest,
	notFound,
	schemaValidationFailed,
	validationFailed,
} from "@ryot-io/contract/errors";
import {
	QuestionResult,
	QuestionRun,
	QuestionSources,
} from "@ryot-io/contract/modules/applications/questions";
import {
	ApplicationActionReference,
	ApplicationSelection,
	Customization,
	CustomizationProposal,
	NumericActionOption,
} from "@ryot-io/contract/modules/applications/schemas";
import {
	SharedAnswers,
	TrackerCatalog,
	TrackerEdit,
	TrackerProposal,
	TrackerResult,
} from "@ryot-io/contract/modules/applications/trackers";
import type { PluginOperationJsonSchema } from "@ryot-io/contract/modules/plugins/manifest";
import { SavedViewReference } from "@ryot-io/contract/modules/plugins/references";
import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { rowsResultSchema, RyotQLResponse } from "@ryot-io/contract/modules/ryotql/language";
import { bindArguments } from "@ryot-io/contract/modules/ryotql/parameters";
import { ExecutionRequest, RequestValues } from "@ryot-io/contract/modules/ryotql/request";
import {
	CreateSavedViewBody,
	UpdateSavedViewBody,
} from "@ryot-io/contract/modules/saved-views/schemas";
import type { AuthorizationContext } from "@ryot-io/contract/oauth";
import { DiscoveryInput, toAgentJsonSchema } from "@ryot-io/contract/schema/agent-tool";
import type { UserId } from "@ryot-io/contract/schema/brands";
import {
	type Capability,
	kernelCapabilityId,
	readHints,
	writeHints,
} from "@ryot-io/contract/schema/capability";
import { JsonValue } from "@ryot-io/contract/schema/json";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { propertySchemaJsonSchema } from "@ryot-io/contract/schema/property-schema-json-schema";
import { strictStruct } from "@ryot-io/contract/schema/utils";
import type { DisplayText } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	allCollectionsRecipe,
	collectionArguments,
	collectionMembersRecipe,
} from "@ryot-io/ryotql-recipes/collections";
import {
	savedViewRecordRecipe,
	savedViewRecordsRecipe,
} from "@ryot-io/ryotql-recipes/saved-view-records";
import { MAX_PAGE_ROWS, queryPaging } from "@ryot-io/ryotql/paging";
import { Context, DateTime, Effect, Layer, Result, Schema } from "effect";

import { PreviewSelection, SelectionProposal } from "#modules/applications/proposal";
import { ApplicationsService } from "#modules/applications/service";
import { HistoryWeeks } from "#modules/applications/weeks";
import { DefinitionCatalog } from "#modules/definitions/catalog";
import { DefinitionRepository } from "#modules/definitions/repository";
import { RyotQLService } from "#modules/ryotql/service";
import { SavedViewsService } from "#modules/saved-views/service";
import { MessageRegistry } from "#platform/messages";

import { dataItems, describeData, modelDisplayText } from "./data-catalog";

type CapabilityFailure = { readonly message: string };
type KernelCapabilityContext = {
	readonly actor: string;
	readonly user: CurrentUserValue;
	readonly idempotencyKey?: string;
	readonly accessClass: "demo" | "standard";
	readonly authorization: Pick<AuthorizationContext, "accessClass">;
};

const arrangementError = (error: { readonly _tag: string }) => ({
	message:
		error._tag === "ApplicationConflict"
			? "The layout has changed or there is no navigation edit to undo. Read the application and preview again."
			: "A destination is unavailable. Read the application and preview again.",
});
const deleteHints = { ...writeHints, destructive: true } as const;
const objectOutput: PluginOperationJsonSchema = { type: "object" };
export const ryotqlOutput = toAgentJsonSchema(Schema.toCodecJson(RyotQLResponse));
const encodeResponseJson = Schema.encodeEffect(Schema.toCodecJson(RyotQLResponse));
export const encodeRyotQLResponse = (response: RyotQLResponse) =>
	Effect.orDie(encodeResponseJson(response));

const RequestInput = Schema.Struct(RequestValues);
const membersRecipe = collectionMembersRecipe();
const memberParameters = {
	fields: Object.fromEntries(
		Object.entries(membersRecipe.parameters.fields).filter(([key]) => key !== "source"),
	),
};

const requestInput = (values: {
	readonly pages: PluginOperationJsonSchema;
	readonly arguments: PluginOperationJsonSchema;
}): Record<string, PluginOperationJsonSchema> => ({
	sort: { type: "string", description: "A sort choice key from the query's sort control" },
	filter: { type: "object", description: "A filter over the query's filter control fields" },
	...values,
});

const pageInput = (name: string): PluginOperationJsonSchema => ({
	type: "object",
	additionalProperties: false,
	description: `Page of '${name}': up to ${MAX_PAGE_ROWS} rows; pass the previous pageInfo.nextCursor as after`,
	properties: {
		after: { minLength: 1, type: "string" },
		limit: { minimum: 1, type: "integer", maximum: MAX_PAGE_ROWS },
	},
});

const pagesInput = (names: ReadonlyArray<string>): PluginOperationJsonSchema => ({
	type: "object",
	additionalProperties: false,
	properties: Object.fromEntries(names.map((name) => [name, pageInput(name)])),
});

const documentPagesInput = (document: RyotQLDocument) =>
	pagesInput(
		Object.entries(document.queries).flatMap(([name, query]) =>
			queryPaging(query) === null ? [] : [name],
		),
	);

export const declaredQueryInput = (
	document: RyotQLDocument,
	title: (text: DisplayText) => string,
): PluginOperationJsonSchema => ({
	type: "object",
	additionalProperties: false,
	properties: requestInput({
		pages: documentPagesInput(document),
		arguments: propertySchemaJsonSchema(document.parameters ?? { fields: {} }, title),
	}),
});

export const computedQueryInput = (
	query: {
		readonly parameters: PropertySchema;
		readonly result: Readonly<Record<string, PluginOperationJsonSchema>>;
	},
	title: (text: DisplayText) => string,
): PluginOperationJsonSchema => ({
	type: "object",
	additionalProperties: false,
	properties: {
		pages: pagesInput(Object.keys(query.result)),
		arguments: propertySchemaJsonSchema(query.parameters, title),
	},
});

export const computedQueryOutput = (rows: Readonly<Record<string, Schema.Top>>) =>
	toAgentJsonSchema(
		Schema.toCodecJson(
			strictStruct({
				execution: RyotQLResponse.fields.execution,
				data: strictStruct(
					Object.fromEntries(
						Object.entries(rows).map(([name, row]) => [name, rowsResultSchema(row)]),
					),
				),
			}),
		),
	);

const decodeRequest = (raw: unknown) =>
	Schema.decodeUnknownEffect(ExecutionRequest)(raw).pipe(
		Effect.mapError((error) => schemaValidationFailed(error.issue)),
	);

type KernelCapabilityDefinition = {
	readonly capability: Capability;
	readonly handle: (
		context: KernelCapabilityContext,
		input: JsonValue,
	) => Effect.Effect<JsonValue, CapabilityFailure>;
};

const define = <S extends Schema.Codec<unknown, unknown>>(definition: {
	readonly input: S;
	readonly slug: string;
	readonly title: string;
	readonly description: string;
	readonly hints: Capability["hints"];
	readonly output?: PluginOperationJsonSchema;
	readonly inputJson?: PluginOperationJsonSchema;
	readonly handle: (
		context: KernelCapabilityContext,
		input: S["Type"],
	) => Effect.Effect<unknown, CapabilityFailure>;
}): KernelCapabilityDefinition => ({
	capability: {
		hints: definition.hints,
		title: definition.title,
		source: { kind: "kernel" },
		description: definition.description,
		id: kernelCapabilityId(definition.slug),
		output: definition.output ?? objectOutput,
		input: definition.inputJson ?? toAgentJsonSchema(definition.input),
	},
	handle: (context, raw) =>
		Schema.decodeEffect(definition.input, { onExcessProperty: "error" })(raw).pipe(
			Effect.mapError((error) => schemaValidationFailed(error.issue)),
			Effect.flatMap((input) => definition.handle(context, input)),
			Effect.flatMap((value) => Schema.decodeUnknownEffect(JsonValue)(value).pipe(Effect.orDie)),
		),
});

export class KernelCapabilities extends Context.Service<KernelCapabilities>()(
	"@ryot-io/kernel-backend/modules/agent-tools/kernel-capabilities/KernelCapabilities",
	{
		make: Effect.gen(function* () {
			const views = yield* SavedViewsService;
			const ryotql = yield* RyotQLService;
			const definitions = yield* DefinitionRepository;
			const catalogs = yield* DefinitionCatalog;
			const messages = yield* MessageRegistry;
			const renderKernel = yield* messages.modelRenderer([]);
			const kernelTitle = modelDisplayText(renderKernel);
			const execute = (
				context: KernelCapabilityContext,
				audience: "kernel" | "plugin",
				request: ExecutionRequest,
			) =>
				ryotql
					.executeForUser(
						context.user.id,
						context.user.preferences.contentLanguage,
						audience,
						request,
						"sandbox",
						context.accessClass,
					)
					.pipe(Effect.flatMap(encodeRyotQLResponse));
			const recipeCapability = (definition: {
				readonly slug: string;
				readonly title: string;
				readonly description: string;
				readonly document: RyotQLDocument;
				readonly audience: "kernel" | "plugin";
			}) =>
				define({
					hints: readHints,
					input: RequestInput,
					output: ryotqlOutput,
					slug: definition.slug,
					title: definition.title,
					description: definition.description,
					inputJson: declaredQueryInput(definition.document, kernelTitle),
					handle: (context, input) =>
						decodeRequest({
							...input,
							source: { kind: "inline", document: definition.document },
						}).pipe(Effect.flatMap((request) => execute(context, definition.audience, request))),
				});
			const describe = Effect.fn("KernelCapabilities.describe")(function* (
				userId: UserId,
				input: DiscoveryInput,
			) {
				const snapshot = yield* definitions.getUserSnapshot(userId, { listed: false });
				const { plugins } = yield* catalogs.forUser(userId);
				const render = yield* messages.modelRenderer(plugins.map((plugin) => plugin.pluginId));
				return describeData(
					dataItems(
						snapshot,
						new Map(plugins.map((plugin) => [plugin.pluginId, plugin.packageId])),
						render,
					),
					input,
				);
			});
			const applications = yield* ApplicationsService;
			const commitSelection = (undo: boolean) =>
				define({
					hints: writeHints,
					input: strictStruct({ proposal: SelectionProposal }),
					slug: undo ? "application.undo" : "application.apply",
					title: undo ? "Undo the latest navigation change" : "Change navigation",
					output: toAgentJsonSchema(
						strictStruct({ revision: Schema.Int, active: Schema.Array(Schema.String) }),
					),
					description:
						"Use the complete proposal from application.preview. The order also changes Home and search. History, shortcuts and imports stay as they are.",
					handle: Effect.fnUntraced(function* (
						context: KernelCapabilityContext,
						{ proposal }: { proposal: SelectionProposal },
					) {
						if (!context.idempotencyKey || proposal.undo !== undo) {
							return yield* Effect.fail({ message: "Preview this navigation change again." });
						}
						const base = {
							submittedAt: proposal.submittedAt,
							idempotencyKey: context.idempotencyKey,
							expectedRevision: proposal.expectedRevision,
						};
						const result = yield* applications
							.edit(
								context.user,
								undo ? base : { ...base, selection: proposal.selection },
								proposal,
								context.actor,
							)
							.pipe(Effect.mapError(arrangementError));
						return { active: proposal.after, revision: result.revision };
					}),
				});
			const all = [
				define({
					hints: readHints,
					input: strictStruct({}),
					slug: "application.customize.options",
					title: "Find shortcuts and question targets",
					description:
						"Get numeric actions and option IDs, active trackers, pinned actions and built-in question scopes. No readings or answers.",
					handle: ({ user, actor, authorization }) =>
						applications
							.customizationOptions(user, actor, authorization)
							.pipe(Effect.mapError(arrangementError)),
					output: toAgentJsonSchema(
						strictStruct({
							active: Schema.Array(Schema.String),
							pinnedActions: Schema.Array(Schema.String),
							actions: Schema.Array(
								strictStruct({
									title: Schema.String,
									action: ApplicationActionReference,
									options: Schema.Array(NumericActionOption),
								}),
							),
							targets: Schema.Array(
								strictStruct({
									key: Schema.String,
									title: Schema.String,
									targets: Schema.Array(
										strictStruct({
											name: Schema.String,
											scope: Schema.String,
											forms: Schema.Boolean,
											kind: Schema.Literals(["item", "event"]),
										}),
									),
								}),
							),
						}),
					),
				}),
				define({
					hints: readHints,
					title: "Preview customization",
					slug: "application.customize.preview",
					input: strictStruct({ change: Customization }),
					output: toAgentJsonSchema(CustomizationProposal),
					handle: ({ user, actor, authorization }, { change }) =>
						applications
							.previewCustomization(user, actor, authorization, change)
							.pipe(Effect.mapError(arrangementError)),
					description:
						"Preview one change. Use shortcut for a numeric option, pin for a tracker, fields to append questions to a built-in scope, form for a known field set (personal scope entry), layout for Home, undo for your latest change. Pass the latest result unchanged to application.customize.apply.",
				}),
				define({
					hints: writeHints,
					input: CustomizationProposal,
					title: "Apply customization",
					slug: "application.customize.apply",
					output: toAgentJsonSchema(
						strictStruct({ revision: Schema.Int, target: Schema.String, applied: Schema.String }),
					),
					description:
						"Confirm only the exact latest customization preview. The result identifies the applied operation and target. After undo, verify the resulting tracker with application.tracker.list if needed. No access to recorded answers.",
					handle: ({ user, actor, authorization, idempotencyKey }, review) =>
						idempotencyKey
							? applications
									.edit(
										user,
										{
											idempotencyKey,
											submittedAt: review.submittedAt,
											expectedRevision: review.expectedRevision,
										},
										undefined,
										actor,
										{ review, authorization },
									)
									.pipe(
										Effect.mapBoth({
											onFailure: arrangementError,
											onSuccess: ({ revision }) => ({
												revision,
												target: review.title,
												applied: review.change.kind,
											}),
										}),
									)
							: Effect.fail({ message: "A confirmed change is required." }),
				}),

				define({
					hints: readHints,
					input: strictStruct({}),
					slug: "application.read",
					title: "Read navigation",
					description:
						"List available destinations, their keys and the current order for Home and search. A null selection uses defaults.",
					output: toAgentJsonSchema(
						strictStruct({
							revision: Schema.Int,
							selection: ApplicationSelection,
							active: Schema.Array(Schema.String),
							catalog: Schema.Array(
								strictStruct({ key: Schema.String, name: Schema.String, summary: Schema.Boolean }),
							),
						}),
					),
					handle: ({ user, actor }) =>
						applications.arrangement(user, actor).pipe(
							Effect.mapError(arrangementError),
							Effect.flatMap(({ active, catalog, revision, selection }) =>
								messages.valueForModel({
									active,
									revision,
									selection,
									catalog: catalog.map(({ key, name, summary }) => ({ key, name, summary })),
								}),
							),
						),
				}),
				define({
					hints: readHints,
					input: PreviewSelection,
					slug: "application.preview",
					title: "Preview navigation",
					output: toAgentJsonSchema(strictStruct({ proposal: SelectionProposal })),
					handle: ({ user, actor }, input) =>
						Effect.gen(function* () {
							const { proposal } = yield* applications
								.preview(user, input, (yield* DateTime.nowAsDate).toISOString(), actor)
								.pipe(Effect.mapError(arrangementError));
							return { proposal };
						}),
					description:
						"Preview an ordered list of visible destination keys. To add a plugin page, append its catalog key to active without duplicates. Private trackers stay in place. Use null for defaults or [] to clear visible destinations. To undo the latest navigation edit, set undo to true and selection to null. Pass the returned proposal unchanged to application.apply or application.undo.",
				}),
				define({
					hints: readHints,
					input: strictStruct({}),
					title: "Read tracker designs",
					slug: "application.tracker.list",
					output: toAgentJsonSchema(strictStruct({ trackers: TrackerCatalog })),
					description:
						"Read explicitly shared tracker designs, field IDs and revisions. Does not return items, entries or answers.",
					handle: ({ user, actor }) =>
						applications
							.trackers(user, actor)
							.pipe(
								Effect.mapBoth({
									onFailure: arrangementError,
									onSuccess: (trackers) => ({ trackers }),
								}),
							),
				}),
				define({
					hints: readHints,
					input: strictStruct({}),
					title: "Read shared answers",
					slug: "application.tracker.shared",
					output: toAgentJsonSchema(SharedAnswers),
					handle: ({ user, actor }) =>
						applications.sharedAnswers(user.id, actor).pipe(Effect.mapError(arrangementError)),
					description:
						"Return explicitly shared answers and, only with separate consent, the item name and total entry count in this tracker. At most the latest 40 authorized entries. Never infer missing answers.",
				}),
				define({
					hints: readHints,
					input: strictStruct({}),
					title: "List shared question sources",
					slug: "application.questions.sources",
					output: toAgentJsonSchema(QuestionSources),
					description:
						"List only sources and field designs explicitly shared with this recipient for questions. No access to other fields or unshared entries.",
					handle: ({ user, actor }) =>
						applications.questionSources(user, actor).pipe(
							Effect.mapError(arrangementError),
							Effect.flatMap((data) => messages.valueForModel(data)),
						),
				}),
				define({
					hints: readHints,
					input: QuestionRun,
					title: "Answer a shared question",
					slug: "application.questions.run",
					output: toAgentJsonSchema(QuestionResult),
					handle: ({ user, actor }, input) =>
						applications.runQuestion(user, input, actor).pipe(Effect.mapError(arrangementError)),
					description:
						"Use only sources from application.questions.sources. Counts cover authorized entries before filtering. Group by item, week, month, entry or trip. For trip use related.source and its links field. For periods related.source counts distinct sessions. Use favorite with true on ratings. Follow every nextOffset. Report incomplete coverage when complete is false. Never infer anything outside shared records. Cite /history?key= with the URL-encoded evidence key.",
				}),
				define({
					hints: readHints,
					input: HistoryWeeks,
					slug: "application.history.weeks",
					title: "Find completions by weekly session count",
					description:
						"Match completions to weeks with exactly count distinct completed sessions by start. Specify completion and session as packageId:entitySchemaSlug. Use the supplied account calendar and history links. Disclose incomplete coverage and never claim absence when complete is false.",
					handle: Effect.fnUntraced(function* ({ user, accessClass }, input) {
						const { plugins } = yield* catalogs.forUser(user.id);
						const allowed = plugins.filter(
							(p) =>
								p.health === "ready" &&
								p.isExecutable &&
								p.isDefinitionEffective &&
								!p.isAccountDisabled,
						);
						if (
							accessClass === "demo" ||
							![input.completion, input.session].every((scope) =>
								allowed.some((p) => scope.startsWith(p.packageId + ":")),
							)
						) {
							return { complete: false, reason: "Tracker unavailable" };
						}
						return yield* applications.weeks(
							user,
							input,
							allowed.map((p) => p.pluginId),
						);
					}),
				}),
				define({
					hints: readHints,
					input: TrackerEdit,
					title: "Preview tracker changes",
					slug: "application.tracker.preview",
					output: toAgentJsonSchema(TrackerProposal),
					handle: ({ user, actor }, input) =>
						applications
							.previewTracker(user, input, actor)
							.pipe(
								Effect.mapError(() => ({
									message: "Review the tracker design, field types and current revision.",
								})),
							),
					description:
						"Preview a personal tracker design. Use new stable IDs for a new tracker and fields, expectedRevision 0, retired false. Reuse itemTypeId only explicitly. Set hintFieldId for a previous answer. Personal fields support ratings (ordered rows), photos, links to History and optional location. Set map true with a location field and revisitFieldId to a yes or no field for filtering. Questions may use explicitly shared fields. Photos stay private. Retire rather than delete fields. Pass the result unchanged to application.tracker.apply.",
				}),
				define({
					hints: writeHints,
					input: TrackerProposal,
					title: "Change tracker",
					slug: "application.tracker.apply",
					output: toAgentJsonSchema(TrackerResult),
					description:
						"Confirm the exact tracker preview. Entries stay private and existing history remains available.",
					handle: ({ user, actor, idempotencyKey }, proposal) =>
						idempotencyKey
							? applications
									.commitTracker(user, proposal, actor)
									.pipe(
										Effect.mapError(() => ({
											message: "Preview the tracker again before applying it.",
										})),
									)
							: Effect.fail({ message: "A confirmed tracker change is required." }),
				}),
				commitSelection(false),
				commitSelection(true),

				define({
					hints: readHints,
					slug: "data.describe",
					input: DiscoveryInput,
					title: "Describe data",
					handle: (context, input) => describe(context.user.id, input),
					description:
						'Find the data RyotQL documents read: kernel:tables/<name> query tables with their fields, <owner>:entities/<slug> entity schemas with their properties and events, and <owner>:relationships/<slug> relationship schemas. Without a query it lists namespaces. Detail "names" returns IDs, "summary" (default) adds field and property names, "full" adds kinds and property schemas.',
				}),
				define({
					slug: "query",
					hints: readHints,
					title: "Run a query",
					output: ryotqlOutput,
					input: Schema.Record(Schema.String, JsonValue),
					description: `Execute an inline RyotQL request using plugin-readable tables and fields. Each query returns up to ${MAX_PAGE_ROWS} rows within a JSON byte budget; follow pageInfo.nextCursor while pageInfo.hasMore is true.`,
					handle: (context, input) =>
						Effect.gen(function* () {
							const request = yield* decodeRequest(input);
							if (request.source.kind !== "inline") {
								return yield* badRequest(kernelMessage("error.agent-tools.inline-source-required"));
							}
							return yield* execute(context, "plugin", request);
						}),
					inputJson: {
						type: "object",
						required: ["source"],
						additionalProperties: false,
						properties: {
							...requestInput({
								arguments: { type: "object" },
								pages: {
									type: "object",
									description: `Pages by query name, each { after?: string, limit?: 1 to ${MAX_PAGE_ROWS} }`,
								},
							}),
							source: {
								type: "object",
								required: ["kind", "document"],
								properties: {
									kind: { const: "inline" },
									query: { type: "string" },
									document: { type: "object" },
								},
							},
						},
					},
				}),
				recipeCapability({
					audience: "plugin",
					slug: "collections.list",
					title: "List collections",
					document: allCollectionsRecipe.document,
					description: "List the user's collections with forward pagination.",
				}),
				define({
					hints: readHints,
					input: RequestInput,
					output: ryotqlOutput,
					slug: "collections.members",
					title: "Read collection members",
					description:
						"Read members of an owned collection using its collectionId, optional searchText, and forward pagination.",
					inputJson: {
						type: "object",
						required: ["arguments"],
						additionalProperties: false,
						properties: requestInput({
							pages: documentPagesInput(membersRecipe.document),
							arguments: propertySchemaJsonSchema(memberParameters, kernelTitle),
						}),
					},
					handle: (context, input) =>
						Effect.gen(function* () {
							const bound = bindArguments(memberParameters, input.arguments);
							if (Result.isFailure(bound)) {
								return yield* validationFailed(
									bound.failure.map(({ path }) => ({
										issue: "invalid-value",
										path: ["arguments", ...path],
									})),
								);
							}
							const collectionId = bound.success["collectionId"];
							if (typeof collectionId !== "string") {
								return yield* validationFailed([
									{ issue: "invalid-type", path: ["arguments", "collectionId"] },
								]);
							}
							const request = yield* decodeRequest({
								...input,
								arguments: { ...bound.success, ...collectionArguments(collectionId) },
								source: {
									kind: "inline",
									query: membersRecipe.query,
									document: membersRecipe.document,
								},
							});
							return yield* execute(context, "plugin", request);
						}),
				}),
				recipeCapability({
					audience: "kernel",
					slug: "saved-views.list",
					title: "List saved views",
					document: savedViewRecordsRecipe.document,
					description: "List owned effective saved views including renderer and query selections.",
				}),
				recipeCapability({
					audience: "kernel",
					slug: "saved-views.get",
					title: "Read saved view",
					document: savedViewRecordRecipe.document,
					description:
						"Read a saved view using arguments.referenceKind (custom, kernel or plugin), savedViewId for custom, slug for builtins, and pluginId for plugin builtins.",
				}),
				define({
					hints: writeHints,
					slug: "saved-views.create",
					title: "Create saved view",
					input: CreateSavedViewBody,
					handle: (context, input) =>
						views.create(context.user, input, undefined, context.idempotencyKey),
					description:
						"Create a saved view; a plugin renderer names a page export of a ready plugin available to the user.",
				}),
				define({
					hints: writeHints,
					slug: "saved-views.update",
					title: "Update saved view",
					description: "Update a saved view by reference.",
					input: Schema.Struct({ body: UpdateSavedViewBody, reference: SavedViewReference }),
					handle: (context, input) =>
						views.update(context.user, input.reference, input.body, context.idempotencyKey),
				}),
				define({
					hints: deleteHints,
					slug: "saved-views.delete",
					title: "Delete saved view",
					description: "Delete a custom saved view by reference.",
					input: Schema.Struct({ reference: SavedViewReference }),
					handle: (context, input) =>
						views.delete(context.user, input.reference, context.idempotencyKey),
				}),
			];
			const byId = new Map<string, KernelCapabilityDefinition>(
				all.map((definition) => [definition.capability.id, definition]),
			);
			const handle = (id: string, context: KernelCapabilityContext, input: JsonValue) => {
				const definition = byId.get(id);
				return definition
					? definition.handle(context, input)
					: Effect.fail(notFound(kernelMessage("error.agent-tools.unknown-capability", { id })));
			};
			return { handle, capabilities: all.map((definition) => definition.capability) };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
