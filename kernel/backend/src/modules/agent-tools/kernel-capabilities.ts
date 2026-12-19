import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import {
	badRequest,
	notFound,
	schemaValidationFailed,
	validationFailed,
} from "@ryot-io/contract/errors";
import { SetupChange } from "@ryot-io/contract/modules/applications/changes";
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
import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { rowsResultSchema, RyotQLResponse } from "@ryot-io/contract/modules/ryotql/language";
import { bindArguments } from "@ryot-io/contract/modules/ryotql/parameters";
import { ExecutionRequest, RequestValues } from "@ryot-io/contract/modules/ryotql/request";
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
import { AgentDraft, makeAgentDrafts } from "#modules/publishing/drafts";
import { RyotQLService } from "#modules/ryotql/service";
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
			? "The layout has changed. Read the application and preview again."
			: "A destination is unavailable. Read the application and preview again.",
});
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
			const changeOutput = { change: Schema.NullOr(SetupChange) };
			const drafts = yield* makeAgentDrafts;
			const all = [
				define({
					hints: readHints,
					input: strictStruct({}),
					slug: "publishing.sources",
					title: "Find what a shared page can show",
					description:
						"List the collections, saved views, item types and numbers a shared page can show, with the exact source, query and arguments to use in publishing.draft.",
					handle: ({ user, accessClass }) =>
						accessClass === "standard"
							? drafts.sources(user)
							: Effect.fail({ message: "This connection cannot read shared page sources." }),
				}),
				define({
					input: AgentDraft,
					hints: writeHints,
					slug: "publishing.draft",
					title: "Save a shared page draft",
					handle: ({ user, accessClass, idempotencyKey }, input) =>
						idempotencyKey && accessClass === "standard"
							? drafts.write(user, idempotencyKey, input)
							: Effect.fail({ message: "A confirmed draft is required." }),
					description:
						"Create a page draft, or change one by passing its page ID and revision. Give every section a short unique ID. The result lists the fields each section can include: add their IDs to include and save again to show them. Fields about the owner stay out unless they asked for them. Nobody else can see a draft. Link the owner to the returned path, where they check and publish it.",
				}),
				define({
					hints: readHints,
					input: strictStruct({}),
					title: "Find shortcut options",
					slug: "application.customize.options",
					description:
						"Get numeric actions and option IDs, active trackers and pinned actions. No readings or answers.",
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
						"Preview one change. Use shortcut for a numeric option, pin for a tracker, form for a personal tracker's current fields. Pass the latest result unchanged to application.customize.apply.",
				}),
				define({
					hints: writeHints,
					input: CustomizationProposal,
					title: "Apply customization",
					slug: "application.customize.apply",
					description:
						"Confirm only the exact latest customization preview. The result identifies the applied operation and target. No access to recorded answers.",
					output: toAgentJsonSchema(
						strictStruct({
							...changeOutput,
							revision: Schema.Int,
							target: Schema.String,
							applied: Schema.String,
						}),
					),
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
											onSuccess: ({ revision, latestChange }) => ({
												revision,
												change: latestChange,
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
						"List available destinations, their keys and the current navigation order, which also sets search scope. A null selection uses defaults. latestChange is your change that can still be undone.",
					output: toAgentJsonSchema(
						strictStruct({
							revision: Schema.Int,
							selection: ApplicationSelection,
							active: Schema.Array(Schema.String),
							latestChange: Schema.NullOr(SetupChange),
							catalog: Schema.Array(strictStruct({ key: Schema.String, name: Schema.String })),
						}),
					),
					handle: ({ user, actor }) =>
						Effect.gen(function* () {
							const { active, catalog, revision, selection } = yield* applications.arrangement(
								user,
								actor,
							);
							return {
								active,
								revision,
								selection,
								latestChange: yield* applications.latestChange(user, actor),
								catalog: yield* messages.valueForModel(
									catalog.map(({ key, name }) => ({ key, name })),
								),
							};
						}).pipe(Effect.mapError(arrangementError)),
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
						"Preview an ordered list of visible destination keys. To add a plugin page, append its catalog key to active without duplicates. Private trackers stay in place. Use null for defaults or [] to clear visible destinations. Pass the returned proposal unchanged to application.apply.",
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
						"Preview a personal tracker design. Use new stable IDs for a new tracker and fields, expectedRevision 0, retired false. Reuse itemTypeId only explicitly. Set hintFieldId for a previous answer. Personal fields support ratings (ordered rows), photos, links to recorded entries and optional location. Set map true with a location field and revisitFieldId to a yes or no field for filtering. Questions may use explicitly shared fields. Photos stay private. Retire rather than delete fields. Pass the result unchanged to application.tracker.apply.",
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
				define({
					hints: writeHints,
					slug: "application.apply",
					title: "Change navigation",
					input: strictStruct({ proposal: SelectionProposal }),
					description:
						"Use the complete proposal from application.preview. The order also changes search. History, shortcuts and imports stay as they are.",
					output: toAgentJsonSchema(
						strictStruct({
							...changeOutput,
							revision: Schema.Int,
							active: Schema.Array(Schema.String),
						}),
					),
					handle: ({ user, actor, idempotencyKey }, { proposal }) =>
						idempotencyKey
							? applications
									.edit(
										user,
										{
											idempotencyKey,
											selection: proposal.selection,
											submittedAt: proposal.submittedAt,
											expectedRevision: proposal.expectedRevision,
										},
										proposal,
										actor,
									)
									.pipe(
										Effect.mapBoth({
											onFailure: arrangementError,
											onSuccess: ({ revision, latestChange }) => ({
												revision,
												change: latestChange,
												active: proposal.after,
											}),
										}),
									)
							: Effect.fail({ message: "Preview this navigation change again." }),
				}),
				define({
					hints: writeHints,
					title: "Undo a change",
					slug: "application.revert",
					input: strictStruct({ change: SetupChange }),
					output: toAgentJsonSchema(strictStruct({ revision: Schema.Int })),
					description:
						"Undo your change while it is still the latest one to its app. Pass a change returned by an apply tool or latestChange from application.read unchanged. Recorded entries stay as they are.",
					handle: Effect.fnUntraced(function* (
						{ user, actor, idempotencyKey }: KernelCapabilityContext,
						{ change }: { change: SetupChange },
					) {
						if (!idempotencyKey) {
							return yield* Effect.fail({ message: "A confirmed undo is required." });
						}
						const { revision } = yield* applications
							.revertChange(
								user,
								{
									idempotencyKey,
									revision: change.revision,
									applicationId: change.applicationId,
									submittedAt: (yield* DateTime.nowAsDate).toISOString(),
								},
								actor,
								change.description,
							)
							.pipe(
								Effect.mapError(() => ({
									message:
										"This change can no longer be undone. Read the application to see what changed since.",
								})),
							);
						return { revision };
					}),
				}),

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
						"Read a saved view using arguments.referenceKind (kernel or plugin), slug, and pluginId for plugin views.",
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
