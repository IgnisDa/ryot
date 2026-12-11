import type { ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import { ManagedAssetResolutionBatch } from "@ryot-io/contract/modules/assets/schemas";
import { CommittedChanges } from "@ryot-io/contract/modules/changes/change-set";
import {
	CollectionResponse,
	type CreateCollectionBody,
	type CreateMembershipBody,
	type DeleteMembershipBody,
	MembershipResponse,
	type ReorderMembershipBody,
	ReorderMembershipResponse,
} from "@ryot-io/contract/modules/collections/schemas";
import {
	EntityEditorSaveOutput,
	EntityEditorSaveRequest,
} from "@ryot-io/contract/modules/entities/editor";
import {
	type RequestEntityEnrichmentBody,
	RequestEntityEnrichmentResult,
} from "@ryot-io/contract/modules/entities/schemas";
import { EntityUpdatedMessage } from "@ryot-io/contract/modules/live-updates/messages";
import type { AuthoredAppSchema } from "@ryot-io/contract/modules/plugins/manifest-text";
import { QueryExecution } from "@ryot-io/contract/modules/ryotql/language";
import {
	DescribeResponse,
	PluginExecutionRequest,
	type PluginExecutionSource,
	VisitorDescribeRequest,
	VisitorRequest,
} from "@ryot-io/contract/modules/ryotql/request";
import { EntityId, type PluginId, type PluginPackageId } from "@ryot-io/contract/schema/brands";
import { isJsonValue, JsonValue } from "@ryot-io/contract/schema/json";
import {
	AddToCollectionOutcome,
	AddToCollectionRequest,
	BackgroundSubmissionOutcome,
	ChangeCollectionMembersOutcome,
	ChangeCollectionMembersRequest,
	DeviceStorageRequest,
	EditCollectionOutcome,
	EditCollectionRequest,
	EntityWatch,
	ExternalLinkRequest,
	ExternalLinkSuccess,
	ManageCollectionReviewsOutcome,
	ManageCollectionReviewsRequest,
	ManageRemindersOutcome,
	ManageRemindersRequest,
	PickEntityOutcome,
	PickEntityRequest,
	PluginAccount,
	PluginBackgroundOperationRequest,
	PluginCalendarSourceVisibilityRequest,
	PluginCollectionRequest,
	PluginDeviceRequest,
	PluginDeviceResult,
	PluginIosLiveActivityListResult,
	PluginIosLiveActivityRequest,
	PluginIosLiveActivityResult,
	PluginManagedAssetResolution,
	PluginThemeSnapshot,
	type PluginUploadRequest,
	PluginUploadResult,
	SharePublicationOutcome,
	SharePublicationRequest,
} from "@ryot-io/plugin-client-contract";
import type { Recipe } from "@ryot-io/ryotql";
import { Effect, Result, Schema } from "effect";

import { decodeFromHost } from "../bridge/receive";
import type {
	BackgroundOperationInvocation,
	BackgroundSettlement,
	EntityUpdate,
	EntityWatchSubscription,
	FileUploadRequest,
	OperationInvocation,
	RyotAddToCollectionRequest,
	RyotChangeCollectionMembersRequest,
	RyotClientAdapter,
	RyotEditCollectionRequest,
	RyotManageCollectionReviewsRequest,
	RyotManageRemindersRequest,
	RyotPageSearchUpdate,
	RyotPickEntityRequest,
	RyotSharePublicationRequest,
} from "./adapter";
import { asTransportError, RyotClientError } from "./errors";
import type { RyotNavigationTarget } from "./navigation-target";

const normalizeInterest = (interest: EntityWatch): EntityWatch => {
	const decoded = Schema.decodeResult(EntityWatch)(interest);
	if (Result.isFailure(decoded)) {
		throw new RyotClientError({ reason: "invalid-input" });
	}
	const foreground = [...new Set(decoded.success.foreground)].sort();
	const roots = new Set(foreground);
	const visible = [...new Set(decoded.success.visible)].filter((id) => !roots.has(id)).sort();
	return { visible, foreground };
};

const BackgroundSettlementMessage = Schema.Struct({
	submissionId: Schema.String,
	outcome: BackgroundSubmissionOutcome,
});

const OperationAdapterResult = Schema.Struct({ value: JsonValue, committed: CommittedChanges });

const decodeCapability = <A>(
	schema: Schema.Codec<A, unknown>,
	value: unknown,
): Effect.Effect<A, RyotClientError> => {
	const decoded = decodeFromHost(schema)(value);
	return Result.isFailure(decoded)
		? Effect.fail(new RyotClientError({ reason: "malformed-result" }))
		: Effect.succeed(decoded.success);
};

const adapterEffect = (call: () => Effect.Effect<unknown, RyotClientError>) =>
	Effect.flatMap(Effect.try({ try: call, catch: asTransportError }), (effect) =>
		Effect.mapError(effect, asTransportError),
	);

const openScreen = <Request, Outcome>(
	requestSchema: Schema.Codec<Request, unknown>,
	outcomeSchema: Schema.Codec<Outcome, unknown>,
	open: undefined | ((request: Request) => Effect.Effect<unknown, RyotClientError>),
	request: unknown,
): Effect.Effect<Outcome, RyotClientError> => {
	const decoded = Schema.decodeUnknownResult(requestSchema)(request);
	if (Result.isFailure(decoded)) {
		return Effect.fail(new RyotClientError({ reason: "invalid-input" }));
	}
	if (!open) {
		return Effect.fail(new RyotClientError({ reason: "unsupported-capability" }));
	}
	return adapterEffect(() => open(decoded.success)).pipe(
		Effect.flatMap((outcome) => decodeCapability(outcomeSchema, outcome)),
	);
};

const decodeQuery = <Success>(
	program: Effect.Effect<unknown, RyotClientError>,
	decode: (response: unknown) => Result.Result<Success, unknown>,
): Effect.Effect<Success, RyotClientError> =>
	program.pipe(
		Effect.flatMap((response) =>
			Effect.try({
				try: () => decode(response),
				catch: () => new RyotClientError({ reason: "malformed-result" }),
			}),
		),
		Effect.flatMap((decoded) =>
			Result.isFailure(decoded)
				? Effect.fail(new RyotClientError({ reason: "malformed-result" }))
				: Effect.succeed(decoded.success),
		),
	);

type MutationSubscriber = {
	readonly hint: () => void;
	readonly refresh: () => Effect.Effect<void>;
};

export const createRyotClient = (adapter: RyotClientAdapter) => {
	const overlays: Array<() => boolean> = [];
	adapter.overlays?.setDismissHandler(() => overlays.at(-1)?.() ?? false);
	const overlayBack = {
		register: (dismiss: () => boolean) => {
			overlays.push(dismiss);
			adapter.overlays?.setCount(overlays.length);
			return () => {
				const index = overlays.lastIndexOf(dismiss);
				if (index !== -1) {
					overlays.splice(index, 1);
					adapter.overlays?.setCount(overlays.length);
				}
			};
		},
	};
	const mutationSubscribers = new Set<MutationSubscriber>();
	const mutationCompleted = {
		hint: () => {
			for (const subscriber of mutationSubscribers) {
				subscriber.hint();
			}
		},
		subscribe: (subscriber: MutationSubscriber) => {
			mutationSubscribers.add(subscriber);
			return () => {
				mutationSubscribers.delete(subscriber);
			};
		},
		refresh: Effect.suspend(() =>
			Effect.forEach([...mutationSubscribers], (subscriber) => subscriber.refresh(), {
				discard: true,
				concurrency: "unbounded",
			}),
		),
	};
	const mutateCollection = <Output extends Schema.Codec<unknown, unknown>>(
		request: unknown,
		outputSchema: Output,
	): Effect.Effect<Output["Type"], RyotClientError> =>
		Effect.gen(function* () {
			const decodedRequest = Schema.decodeUnknownResult(PluginCollectionRequest)(request);
			if (Result.isFailure(decodedRequest)) {
				return yield* new RyotClientError({ reason: "invalid-input" });
			}
			const mutate = adapter.mutateCollection;
			if (!mutate) {
				return yield* new RyotClientError({ reason: "unsupported-capability" });
			}
			const value = yield* adapterEffect(() => mutate(decodedRequest.success));
			const decoded = yield* decodeCapability(outputSchema, value);
			yield* mutationCompleted.refresh;
			return decoded;
		});
	const setCalendarSourceVisibility = (
		request: Schema.Codec.Encoded<typeof PluginCalendarSourceVisibilityRequest>,
	): Effect.Effect<void, RyotClientError> =>
		Effect.gen(function* () {
			const decodedRequest = Schema.decodeResult(PluginCalendarSourceVisibilityRequest)(request);
			if (Result.isFailure(decodedRequest)) {
				return yield* new RyotClientError({ reason: "invalid-input" });
			}
			const setVisibility = adapter.setCalendarSourceVisibility;
			if (!setVisibility) {
				return yield* new RyotClientError({ reason: "unsupported-capability" });
			}
			yield* adapterEffect(() => setVisibility(decodedRequest.success));
			yield* mutationCompleted.refresh;
			return undefined;
		});
	const saveEntity = (
		request: Schema.Codec.Encoded<typeof EntityEditorSaveRequest>,
	): Effect.Effect<EntityEditorSaveOutput, RyotClientError> =>
		Effect.gen(function* () {
			const decodedRequest = Schema.decodeResult(EntityEditorSaveRequest)(request);
			if (Result.isFailure(decodedRequest)) {
				return yield* new RyotClientError({ reason: "invalid-input" });
			}
			const save = adapter.saveEntity;
			if (!save) {
				return yield* new RyotClientError({ reason: "unsupported-capability" });
			}
			const output = yield* decodeCapability(
				EntityEditorSaveOutput,
				yield* adapterEffect(() => save(decodedRequest.success)),
			);
			if (output.kind === "saved" || output.kind === "deleted") {
				yield* mutationCompleted.refresh;
			}
			return output;
		});
	const accessDeviceStorage = (
		request: unknown,
	): Effect.Effect<null | JsonValue, RyotClientError> =>
		Effect.gen(function* () {
			const decodedRequest = Schema.decodeUnknownResult(DeviceStorageRequest)(request);
			if (Result.isFailure(decodedRequest)) {
				return yield* new RyotClientError({ reason: "invalid-input" });
			}
			const access = adapter.accessDeviceStorage;
			if (!access) {
				return yield* new RyotClientError({ reason: "unsupported-capability" });
			}
			const value = yield* adapterEffect(() => access(decodedRequest.success));
			if (value !== null && !isJsonValue(value)) {
				return yield* new RyotClientError({ reason: "malformed-result" });
			}
			return value;
		});
	const readUserSettings = (
		pluginId: PluginId,
	): Effect.Effect<Readonly<Record<string, JsonValue>>, RyotClientError> =>
		Effect.gen(function* () {
			const read = adapter.readUserSettings;
			if (!read) {
				return yield* new RyotClientError({ reason: "unsupported-capability" });
			}
			return yield* decodeCapability(
				Schema.Record(Schema.String, JsonValue),
				yield* adapterEffect(() => read(pluginId)),
			);
		});
	const account: Effect.Effect<PluginAccount, RyotClientError> = Effect.gen(function* () {
		const read = adapter.readAccount;
		if (!read) {
			return yield* new RyotClientError({ reason: "unsupported-capability" });
		}
		return yield* decodeCapability(PluginAccount, yield* adapterEffect(read));
	});
	const requestEnrichment = (
		request: Omit<typeof RequestEntityEnrichmentBody.Type, "pluginId"> & {
			readonly entityId: string;
			readonly packageId: PluginPackageId;
		},
	): Effect.Effect<Schema.Schema.Type<typeof RequestEntityEnrichmentResult>, RyotClientError> =>
		Effect.gen(function* () {
			const enrich = adapter.requestEnrichment;
			const pluginIdentity = adapter.pluginIdentity;
			if (!enrich || !pluginIdentity) {
				return yield* new RyotClientError({ reason: "unsupported-capability" });
			}
			const entityId = Schema.decodeResult(EntityId)(request.entityId);
			if (Result.isFailure(entityId)) {
				return yield* new RyotClientError({ reason: "invalid-input" });
			}
			const { pluginId } = yield* Effect.try({
				catch: asTransportError,
				try: () => pluginIdentity(request.packageId),
			});
			const result = yield* decodeCapability(
				RequestEntityEnrichmentResult,
				yield* adapterEffect(() =>
					enrich({
						pluginId,
						action: request.action,
						entityId: entityId.success,
						operation: request.operation,
					}),
				),
			);
			yield* mutationCompleted.refresh;
			return result;
		});
	let themeSnapshotInput: unknown;
	let themeSnapshot: undefined | PluginThemeSnapshot;
	const decodeThemeSnapshot = (value: unknown): PluginThemeSnapshot => {
		if (themeSnapshot && Object.is(value, themeSnapshotInput)) {
			return themeSnapshot;
		}
		const decoded = decodeFromHost(PluginThemeSnapshot)(value);
		if (Result.isFailure(decoded)) {
			throw new RyotClientError({ reason: "malformed-result" });
		}
		themeSnapshot = decoded.success;
		themeSnapshotInput = value;
		return themeSnapshot;
	};
	const getThemeSnapshot = () => {
		if (!adapter.theme) {
			throw new RyotClientError({ reason: "unsupported-capability" });
		}
		try {
			return decodeThemeSnapshot(adapter.theme.getSnapshot());
		} catch (error) {
			throw asTransportError(error);
		}
	};
	const navigate = (mode: "push" | "replace", target: RyotNavigationTarget) => {
		if (!adapter.navigate) {
			throw new RyotClientError({ reason: "unsupported-capability" });
		}
		try {
			adapter.navigate(mode, target);
		} catch (error) {
			throw asTransportError(error);
		}
	};
	const navigatePageSearch = (mode: "push" | "replace", update: RyotPageSearchUpdate) => {
		if (!adapter.navigatePageSearch) {
			throw new RyotClientError({ reason: "unsupported-capability" });
		}
		try {
			adapter.navigatePageSearch(mode, update);
		} catch (error) {
			throw asTransportError(error);
		}
	};
	const pickEntity = (request: RyotPickEntityRequest) =>
		openScreen(PickEntityRequest, PickEntityOutcome, adapter.pickEntity, request);
	const refreshAfterHostScreen = Effect.fnUntraced(function* (
		outcome:
			| EditCollectionOutcome
			| AddToCollectionOutcome
			| ManageRemindersOutcome
			| ManageCollectionReviewsOutcome
			| ChangeCollectionMembersOutcome,
	) {
		if (outcome.kind !== "cancelled") {
			yield* mutationCompleted.refresh;
		}
	});
	const editCollection = (request: RyotEditCollectionRequest) =>
		openScreen(EditCollectionRequest, EditCollectionOutcome, adapter.editCollection, request).pipe(
			Effect.tap(refreshAfterHostScreen),
		);
	const addToCollection = (request: RyotAddToCollectionRequest) =>
		openScreen(
			AddToCollectionRequest,
			AddToCollectionOutcome,
			adapter.addToCollection,
			request,
		).pipe(Effect.tap(refreshAfterHostScreen));
	const manageReminders = (request: RyotManageRemindersRequest) =>
		openScreen(
			ManageRemindersRequest,
			ManageRemindersOutcome,
			adapter.manageReminders,
			request,
		).pipe(Effect.tap(refreshAfterHostScreen));
	const manageCollectionReviews = (request: RyotManageCollectionReviewsRequest) =>
		openScreen(
			ManageCollectionReviewsRequest,
			ManageCollectionReviewsOutcome,
			adapter.manageCollectionReviews,
			request,
		).pipe(Effect.tap(refreshAfterHostScreen));
	const changeCollectionMembers = (request: RyotChangeCollectionMembersRequest) =>
		openScreen(
			ChangeCollectionMembersRequest,
			ChangeCollectionMembersOutcome,
			adapter.changeCollectionMembers,
			request,
		).pipe(Effect.tap(refreshAfterHostScreen));
	const sharePublication = (request: RyotSharePublicationRequest) =>
		openScreen(SharePublicationRequest, SharePublicationOutcome, adapter.sharePublication, request);
	const requestUpload = (request: PluginUploadRequest) =>
		adapterEffect(() => adapter.upload(request)).pipe(
			Effect.flatMap((value) => decodeCapability(PluginUploadResult, value)),
		);
	const uploadFile = (action: "temporary" | "permanent", request: FileUploadRequest) =>
		request.source instanceof Blob
			? requestUpload({ ...request, action })
			: Effect.fail(new RyotClientError({ reason: "invalid-input" }));
	const uploadTemporary = (request: FileUploadRequest) =>
		Effect.flatMap(uploadFile("temporary", request), (result) =>
			result.action === "temporary"
				? Effect.succeed(result.token)
				: Effect.fail(new RyotClientError({ reason: "malformed-result" })),
		);
	const uploadPermanent = (request: FileUploadRequest) =>
		Effect.flatMap(uploadFile("permanent", request), (result) =>
			result.action === "permanent"
				? Effect.succeed(result.asset)
				: Effect.fail(new RyotClientError({ reason: "malformed-result" })),
		);
	const invokeIosLiveActivity = Effect.fnUntraced(function* <A>(
		request: PluginIosLiveActivityRequest,
		resultSchema: Schema.Codec<A, unknown>,
	): Effect.fn.Return<A, RyotClientError> {
		const decoded = Schema.decodeResult(PluginIosLiveActivityRequest)(request);
		if (Result.isFailure(decoded)) {
			return yield* new RyotClientError({ reason: "invalid-input" });
		}
		const iosLiveActivity = adapter.iosLiveActivity;
		if (!iosLiveActivity) {
			return yield* new RyotClientError({ reason: "unsupported-capability" });
		}
		return yield* decodeCapability(
			resultSchema,
			yield* adapterEffect(() => iosLiveActivity(decoded.success)),
		);
	});

	const queryRecipe = Effect.fnUntraced(function* <
		Success,
		const Parameters extends AuthoredAppSchema,
	>(
		recipe: Recipe<Success, Parameters>,
		arguments_: NoInfer<Recipe.Arguments<Recipe<Success, Parameters>>>,
		options: Omit<PluginExecutionRequest, "source" | "arguments"> = {},
		source: PluginExecutionSource = {
			kind: "inline",
			document: recipe.document,
			...(recipe.query === undefined ? {} : { query: recipe.query }),
		},
	) {
		const request = Schema.decodeUnknownResult(PluginExecutionRequest)({
			...options,
			source,
			arguments: Object.fromEntries(
				Object.entries(arguments_).filter(([, value]) => value !== undefined),
			),
		});
		if (Result.isFailure(request)) {
			return yield* new RyotClientError({ reason: "invalid-input" });
		}
		const response = yield* adapterEffect(() => adapter.query(request.success));
		const decoded = yield* Effect.try({
			try: () => recipe.decode(response),
			catch: () => new RyotClientError({ reason: "malformed-result" }),
		});
		if (Result.isFailure(decoded)) {
			return yield* new RyotClientError({ reason: "malformed-result" });
		}
		return { response, data: decoded.success };
	});

	const invokeCommitted = <
		Input extends Schema.Codec<unknown, unknown>,
		Output extends Schema.Codec<unknown, unknown>,
	>(
		request: OperationInvocation<Input, Output>,
	): Effect.Effect<
		{ readonly output: Output["Type"]; readonly committed: CommittedChanges },
		RyotClientError
	> =>
		Effect.gen(function* () {
			const input = yield* Schema.encodeUnknownEffect(Schema.toCodecJson(request.inputSchema))(
				request.input,
			).pipe(Effect.mapError(() => new RyotClientError({ reason: "invalid-input" })));
			const invoke = adapter.invokeOperation;
			if (!invoke) {
				return yield* new RyotClientError({ reason: "unsupported-capability" });
			}
			const result = yield* adapterEffect(() =>
				invoke({
					input,
					slug: request.slug,
					packageId: request.packageId,
					...(request.idempotencyKey === undefined
						? {}
						: { idempotencyKey: request.idempotencyKey }),
					...(request.submittedAt === undefined ? {} : { submittedAt: request.submittedAt }),
				}),
			);
			const { value, committed } = yield* decodeCapability(OperationAdapterResult, result);
			const output = yield* decodeCapability(request.output, value);
			if (request.refreshOnSuccess !== false) {
				yield* mutationCompleted.refresh;
			}
			return { output, committed };
		});
	const executeQuery = <Success>(
		request: PluginExecutionRequest,
		decode: (response: unknown) => Result.Result<Success, unknown>,
	) =>
		decodeQuery(
			adapterEffect(() => adapter.query(request)),
			decode,
		);

	return {
		account,
		overlayBack,
		mutationCompleted,
		userSettings: readUserSettings,
		uploads: { uploadPermanent, uploadTemporary },
		calendarSources: { setVisibility: setCalendarSourceVisibility },
		screens: {
			pickEntity,
			editCollection,
			addToCollection,
			manageReminders,
			sharePublication,
			manageCollectionReviews,
			changeCollectionMembers,
		},
		pluginIdentity: (packageId: PluginPackageId) => {
			if (!adapter.pluginIdentity) {
				throw new RyotClientError({ reason: "invalid-request" });
			}
			return adapter.pluginIdentity(packageId);
		},
		persistence: {
			registerFlush: (flush: () => Effect.Effect<void, RyotClientError>) => {
				if (!adapter.registerFlush) {
					throw new RyotClientError({ reason: "unsupported-capability" });
				}
				return adapter.registerFlush(flush);
			},
		},
		navigation: {
			push: (target: RyotNavigationTarget) => navigate("push", target),
			replace: (target: RyotNavigationTarget) => navigate("replace", target),
			pageSearch: {
				push: (update: RyotPageSearchUpdate) => navigatePageSearch("push", update),
				replace: (update: RyotPageSearchUpdate) => navigatePageSearch("replace", update),
			},
		},
		theme: {
			getSnapshot: getThemeSnapshot,
			subscribe: (listener: () => void) => {
				if (!adapter.theme) {
					throw new RyotClientError({ reason: "unsupported-capability" });
				}
				try {
					return adapter.theme.subscribe(() => {
						getThemeSnapshot();
						listener();
					});
				} catch (error) {
					throw asTransportError(error);
				}
			},
		},
		deviceStorage: {
			get: (pluginId: PluginId, key: string) =>
				accessDeviceStorage({ key, pluginId, action: "get" }),
			remove: (pluginId: PluginId, key: string) =>
				Effect.asVoid(accessDeviceStorage({ key, pluginId, action: "remove" })),
			set: (pluginId: PluginId, key: string, value: JsonValue) =>
				Effect.asVoid(accessDeviceStorage({ key, value, pluginId, action: "set" })),
		},
		device: (request: PluginDeviceRequest): Effect.Effect<PluginDeviceResult, RyotClientError> =>
			Effect.gen(function* () {
				const decoded = Schema.decodeResult(PluginDeviceRequest)(request);
				if (Result.isFailure(decoded)) {
					return yield* new RyotClientError({ reason: "invalid-input" });
				}
				const device = adapter.device;
				if (!device) {
					return yield* new RyotClientError({ reason: "unsupported-capability" });
				}
				return yield* decodeCapability(
					PluginDeviceResult,
					yield* adapterEffect(() => device(decoded.success)),
				);
			}),
		links: {
			open: (request: Schema.Codec.Encoded<typeof ExternalLinkRequest>) =>
				Effect.gen(function* () {
					const decoded = Schema.decodeResult(ExternalLinkRequest)(request);
					if (Result.isFailure(decoded)) {
						return yield* new RyotClientError({ reason: "invalid-request" });
					}
					const open = adapter.openExternalLink;
					if (!open) {
						return yield* new RyotClientError({ reason: "unsupported-capability" });
					}
					const value = yield* adapterEffect(() => open(decoded.success));
					return yield* decodeCapability(ExternalLinkSuccess, value);
				}),
		},
		collections: {
			create: (input: typeof CreateCollectionBody.Encoded) =>
				mutateCollection({ input, action: "create" }, CollectionResponse),
			upsertMembership: (input: typeof CreateMembershipBody.Encoded) =>
				mutateCollection({ input, action: "upsert-membership" }, MembershipResponse),
			removeMembership: (input: typeof DeleteMembershipBody.Encoded) =>
				mutateCollection({ input, action: "remove-membership" }, MembershipResponse),
			reorderMembership: (input: typeof ReorderMembershipBody.Encoded) =>
				mutateCollection({ input, action: "reorder-membership" }, ReorderMembershipResponse),
		},
		iosLiveActivities: {
			end: (
				request: Omit<Extract<PluginIosLiveActivityRequest, { readonly action: "end" }>, "action">,
			) => invokeIosLiveActivity({ ...request, action: "end" }, PluginIosLiveActivityResult),
			list: (
				request: Omit<Extract<PluginIosLiveActivityRequest, { readonly action: "list" }>, "action">,
			) => invokeIosLiveActivity({ ...request, action: "list" }, PluginIosLiveActivityListResult),
			start: (
				request: Omit<
					Extract<PluginIosLiveActivityRequest, { readonly action: "start" }>,
					"action"
				>,
			) => invokeIosLiveActivity({ ...request, action: "start" }, PluginIosLiveActivityResult),
			update: (
				request: Omit<
					Extract<PluginIosLiveActivityRequest, { readonly action: "update" }>,
					"action"
				>,
			) => invokeIosLiveActivity({ ...request, action: "update" }, PluginIosLiveActivityResult),
			availability: (
				request: Omit<
					Extract<PluginIosLiveActivityRequest, { readonly action: "availability" }>,
					"action"
				>,
			) =>
				invokeIosLiveActivity({ ...request, action: "availability" }, PluginIosLiveActivityResult),
		},
		assets: {
			resolve: (assets: readonly ManagedAssetLocator[]) =>
				Effect.gen(function* () {
					const decodedAssets = Schema.decodeResult(ManagedAssetResolutionBatch)(assets);
					if (Result.isFailure(decodedAssets)) {
						return yield* new RyotClientError({ reason: "invalid-input" });
					}
					const resolve = adapter.resolveAssets;
					if (!resolve) {
						return yield* new RyotClientError({ reason: "unsupported-capability" });
					}
					const value = yield* adapterEffect(() => resolve(decodedAssets.success));
					const decoded = decodeFromHost(Schema.Array(PluginManagedAssetResolution))(value);
					if (
						Result.isFailure(decoded) ||
						decoded.success.length !== decodedAssets.success.length ||
						decoded.success.some((resolution, index) => {
							const requested = decodedAssets.success[index];
							return (
								requested === undefined ||
								resolution.asset.type !== requested.type ||
								resolution.asset.key !== requested.key
							);
						})
					) {
						return yield* new RyotClientError({ reason: "malformed-result" });
					}
					return decoded.success;
				}),
		},
		entities: {
			save: saveEntity,
			requestEnrichment,
			watch: (
				interest: EntityWatch,
				onUpdate: (update: EntityUpdate) => void,
			): EntityWatchSubscription => {
				const normalized = normalizeInterest(interest);
				if (!adapter.watchEntities) {
					throw new RyotClientError({ reason: "unsupported-capability" });
				}
				let disposed = false;
				try {
					const subscription = adapter.watchEntities(normalized, (value) => {
						if (disposed) {
							return;
						}
						const decoded = Schema.decodeResult(EntityUpdatedMessage)(value);
						if (Result.isFailure(decoded)) {
							throw new RyotClientError({ reason: "malformed-result" });
						}
						onUpdate({ reason: decoded.success.reason, entityId: decoded.success.entityId });
					});
					return {
						dispose: () => {
							if (disposed) {
								return;
							}
							disposed = true;
							try {
								subscription.dispose();
							} catch (error) {
								throw asTransportError(error);
							}
						},
						update: (next) => {
							const normalizedNext = normalizeInterest(next);
							if (disposed) {
								throw new RyotClientError({ reason: "disposed" });
							}
							try {
								subscription.update(normalizedNext);
							} catch (error) {
								throw asTransportError(error);
							}
						},
					};
				} catch (error) {
					throw asTransportError(error);
				}
			},
		},
		publication: {
			describe: (name: string, argumentsValue?: PluginExecutionRequest["arguments"]) =>
				Effect.gen(function* () {
					const describePublication = adapter.publicationDescribe;
					if (!describePublication) {
						return yield* new RyotClientError({ reason: "invalid-request" });
					}
					const parsed = Schema.decodeResult(VisitorDescribeRequest)({
						query: name,
						...(argumentsValue === undefined ? {} : { arguments: argumentsValue }),
					});
					if (Result.isFailure(parsed)) {
						return yield* new RyotClientError({ reason: "invalid-input" });
					}
					return yield* adapterEffect(() => describePublication(parsed.success)).pipe(
						Effect.flatMap((value) => decodeCapability(DescribeResponse, value)),
					);
				}),
			query: <Success>(
				name: string,
				request: Omit<PluginExecutionRequest, "source"> & {
					readonly decode: (response: unknown) => Result.Result<Success, unknown>;
				},
			): Effect.Effect<Success, RyotClientError> =>
				Effect.gen(function* () {
					const query = adapter.publicationQuery;
					if (!query) {
						return yield* new RyotClientError({ reason: "invalid-request" });
					}
					const { decode, ...values } = request;
					const parsed = Schema.decodeResult(VisitorRequest)({ ...values, query: name });
					if (Result.isFailure(parsed)) {
						return yield* new RyotClientError({ reason: "invalid-input" });
					}
					return yield* decodeQuery(
						adapterEffect(() => query(parsed.success)),
						decode,
					);
				}),
		},
		data: {
			execute: executeQuery,
			query: <Success, const Parameters extends AuthoredAppSchema>(
				recipe: Recipe<Success, Parameters>,
				arguments_: NoInfer<Recipe.Arguments<Recipe<Success, Parameters>>>,
				options: Omit<PluginExecutionRequest, "source" | "arguments"> = {},
			) => queryRecipe(recipe, arguments_, options).pipe(Effect.map(({ data }) => data)),
			queryDeclared: <Success, const Parameters extends AuthoredAppSchema>(
				recipe: Recipe<Success, Parameters>,
				source: Omit<Extract<PluginExecutionSource, { readonly kind: "plugin" }>, "kind">,
				arguments_: NoInfer<Recipe.Arguments<Recipe<Success, Parameters>>>,
				options: Omit<PluginExecutionRequest, "source" | "arguments"> = {},
			) =>
				queryRecipe(recipe, arguments_, options, { kind: "plugin", ...source }).pipe(
					Effect.map(({ data }) => data),
				),
			describe: (
				source: PluginExecutionSource,
				argumentsValue?: PluginExecutionRequest["arguments"],
			) => {
				const describe = adapter.describe;
				return describe
					? adapterEffect(() =>
							describe({
								source,
								...(argumentsValue === undefined ? {} : { arguments: argumentsValue }),
							}),
						).pipe(Effect.flatMap((value) => decodeCapability(DescribeResponse, value)))
					: Effect.fail(new RyotClientError({ reason: "unsupported-capability" }));
			},
			queryWithExecution: <Success, const Parameters extends AuthoredAppSchema>(
				recipe: Recipe<Success, Parameters>,
				arguments_: NoInfer<Recipe.Arguments<Recipe<Success, Parameters>>>,
				options: Omit<PluginExecutionRequest, "source" | "arguments"> = {},
			) =>
				queryRecipe(recipe, arguments_, options).pipe(
					Effect.flatMap(({ data, response }) =>
						decodeCapability(Schema.Struct({ execution: QueryExecution }), response).pipe(
							Effect.map(({ execution }) => ({ data, execution })),
						),
					),
				),
		},
		operations: {
			invokeCommitted,
			invoke: <
				Input extends Schema.Codec<unknown, unknown>,
				Output extends Schema.Codec<unknown, unknown>,
			>(
				request: OperationInvocation<Input, Output>,
			): Effect.Effect<Output["Type"], RyotClientError> =>
				invokeCommitted(request).pipe(Effect.map(({ output }) => output)),
			backgroundSettled: (listener: (settlement: BackgroundSettlement) => void) => {
				const subscribe = adapter.subscribeBackgroundSettled;
				if (!subscribe) {
					throw new RyotClientError({ reason: "unsupported-capability" });
				}
				return subscribe((value) => {
					const decoded = decodeFromHost(BackgroundSettlementMessage)(value);
					if (Result.isSuccess(decoded)) {
						listener(decoded.success);
					}
				});
			},
			submitBackground: <Input extends Schema.Codec<unknown, unknown>>(
				request: BackgroundOperationInvocation<Input>,
			): Effect.Effect<string, RyotClientError> =>
				Effect.gen(function* () {
					const input = yield* Schema.encodeUnknownEffect(Schema.toCodecJson(request.inputSchema))(
						request.input,
					).pipe(Effect.mapError(() => new RyotClientError({ reason: "invalid-input" })));
					const decoded = Schema.decodeResult(PluginBackgroundOperationRequest)({
						input,
						label: request.label,
						operationSlug: request.slug,
						packageId: request.packageId,
						submittedAt: request.submittedAt,
						idempotencyKey: request.idempotencyKey,
					});
					if (Result.isFailure(decoded)) {
						return yield* new RyotClientError({ reason: "invalid-input" });
					}
					const submit = adapter.submitBackground;
					if (!submit) {
						return yield* new RyotClientError({ reason: "unsupported-capability" });
					}
					const { operationSlug, ...submission } = decoded.success;
					const value = yield* adapterEffect(() => submit({ ...submission, slug: operationSlug }));
					return yield* decodeCapability(Schema.String, value);
				}),
		},
	};
};

export type RyotClient = ReturnType<typeof createRyotClient>;
