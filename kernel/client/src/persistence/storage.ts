import { InvokeApplicationAction } from "@ryot-io/contract/modules/applications/schemas";
import { identityTupleKey } from "@ryot-io/contract/modules/plugins/references";
import {
	type PluginId,
	type SandboxProviderId as ProviderId,
	SandboxProviderId,
} from "@ryot-io/contract/schema/brands";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { LocaleTag } from "@ryot-io/i18n/locale";
import { DEVICE_STORAGE_PLUGIN_MAX_BYTES } from "@ryot-io/plugin-client-contract";
import { utf8ByteLength } from "@ryot-io/ts-utils/bytes";
import { Clock, Context, Duration, Effect, Layer, Option, Schema } from "effect";

import { readAppId } from "#/api/application-id";
import { parseServerSelection, type ServerOrigin } from "#/api/origin";
import { type ApiScope, apiScopeKey } from "#/api/scope";
import { type RecentDestination, RecentDestinations } from "#/modules/command-center/recents";
import { DeviceState, emptyDeviceState } from "#/modules/device/state";
import { journalDraftKey, writeJournalDraft } from "#/modules/home/journal-draft";
import { isThemePreference, type ThemePreference } from "#/modules/theme/preference";
import { clearQueuedPhotos } from "#/modules/trackers/photo-storage";
import { clearTrackerDrafts } from "#/modules/trackers/records-storage";

import { createPluginPermissions } from "./plugin-permissions";

const RYOT_STORAGE_PREFIX = "ryot:";
export const THEME_PREFERENCE_KEY = `${RYOT_STORAGE_PREFIX}theme`;
const INTERFACE_LOCALE_KEY = `${RYOT_STORAGE_PREFIX}interface-locale`;
const DEVICE_STATE_KEY = `${RYOT_STORAGE_PREFIX}device-alerts`;
export const SERVER_SELECTION_KEY = `${RYOT_STORAGE_PREFIX}server-url`;
const appStorageKey = (key: string, id: null | string) => (id === null ? key : key + ":app:" + id);
export const recentDestinationsKey = (scope: ApiScope, id = readAppId()) =>
	appStorageKey(`${RYOT_STORAGE_PREFIX}recent-destinations:${apiScopeKey(scope)}`, id);
const sentDocumentsKey = (scope: ApiScope) =>
	`${RYOT_STORAGE_PREFIX}sent-documents:${apiScopeKey(scope)}`;
export const pendingActionsKey = (scope: ApiScope, id = readAppId()) =>
	appStorageKey(`${RYOT_STORAGE_PREFIX}pending-actions:${apiScopeKey(scope)}`, id);
export const actionDraftsKey = (scope: ApiScope, id = readAppId()) =>
	appStorageKey(`${RYOT_STORAGE_PREFIX}action-drafts:${apiScopeKey(scope)}`, id);
export const rememberedProviderKey = (scope: ApiScope, schemaKey: string) =>
	`${RYOT_STORAGE_PREFIX}remembered-provider:${apiScopeKey(scope)}:${schemaKey}`;

const proofPrefix = (origin: ServerOrigin) =>
	RYOT_STORAGE_PREFIX + "deletion-check:" + origin + ":";
const proofKey = (scope: ApiScope) => proofPrefix(scope.serverUrl) + scope.userId;
const upgradeNoticeKey = (scope: ApiScope) =>
	`${RYOT_STORAGE_PREFIX}upgrade-notice-dismissed:${apiScopeKey(scope)}`;

const DEVICE_STORAGE_PREFIX = `${RYOT_STORAGE_PREFIX}device-storage:`;
export const deviceStorageKey = (scope: ApiScope, pluginId: PluginId, key: string) =>
	`${DEVICE_STORAGE_PREFIX}${identityTupleKey(scope.serverUrl, scope.userId, pluginId, key)}`;
const deviceStorageOwnerPrefix = (...owner: readonly string[]) =>
	`${DEVICE_STORAGE_PREFIX}${identityTupleKey(...owner).slice(0, -1)},`;

export type BrowserStorage = Pick<Storage, "key" | "length" | "getItem" | "setItem" | "removeItem">;

type PendingAction = typeof InvokeApplicationAction.Type;

const ActionDraft = Schema.Struct({
	value: Schema.String,
	origin: Schema.String,
	savedAt: Schema.Finite,
	shortcutId: Schema.String,
	unit: Schema.NullOr(Schema.String),
});
export type ActionDraft = Omit<typeof ActionDraft.Type, "savedAt">;
const ACTION_DRAFT_LIFETIME = Duration.toMillis(Duration.days(1));
export class DeviceStorageQuotaError extends Schema.TaggedError<
	DeviceStorageQuotaError,
	{ readonly brand: unique symbol }
>()("DeviceStorageQuotaError", {}) {}

export class DeviceStateAccessError extends Schema.TaggedError<
	DeviceStateAccessError,
	{ readonly brand: unique symbol }
>()("DeviceStateAccessError", { cause: Schema.Unknown }) {}

export class DeviceStorageAccessError extends Schema.TaggedError<
	DeviceStorageAccessError,
	{ readonly brand: unique symbol }
>()("DeviceStorageAccessError", { cause: Schema.Unknown }) {}

const browserStorage = () => {
	try {
		return globalThis.localStorage;
	} catch {
		return undefined;
	}
};
const decodeRecentDestinations = Schema.decodeUnknownOption(
	Schema.fromJsonString(RecentDestinations),
);
const encodeRecentDestinations = Schema.encodeEffect(Schema.fromJsonString(RecentDestinations));
const SENT_DOCUMENTS_KEPT = 400;
const SentDocuments = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeSentDocuments = Schema.decodeUnknownOption(SentDocuments);
const encodeSentDocuments = Schema.encodeEffect(SentDocuments);
const readSentDocuments = (
	storage: undefined | BrowserStorage,
	scope: ApiScope,
): readonly string[] =>
	Option.getOrElse(
		decodeSentDocuments(storage?.getItem(sentDocumentsKey(scope)) ?? "[]"),
		() => [],
	);
const bestEffort = <A>(fallback: A, evaluate: () => A) =>
	Effect.sync(() => {
		try {
			return evaluate();
		} catch {
			return fallback;
		}
	});
const isLocaleTag = Schema.is(LocaleTag);
const isSandboxProviderId = Schema.is(SandboxProviderId);
const decodeDeviceState = Schema.decodeUnknownEffect(Schema.fromJsonString(DeviceState));
const encodeDeviceState = Schema.encodeEffect(Schema.fromJsonString(DeviceState));
const PendingActions = Schema.fromJsonString(Schema.Array(InvokeApplicationAction));
const decodePendingActions = Schema.decodeUnknownOption(PendingActions);
const encodePendingActions = Schema.encodeEffect(PendingActions);
const ActionDrafts = Schema.fromJsonString(Schema.Array(ActionDraft));
const decodeActionDrafts = Schema.decodeUnknownOption(ActionDrafts);
const encodeActionDrafts = Schema.encodeEffect(ActionDrafts);
const decodeDeviceStorageValue = Schema.decodeUnknownOption(Schema.fromJsonString(JsonValue));
const encodeDeviceStorageValue = Schema.encodeEffect(Schema.fromJsonString(JsonValue));
const deviceStateAccessError = (cause: unknown) => new DeviceStateAccessError({ cause });
const unavailableDeviceStorageError = () =>
	new DeviceStorageAccessError({ cause: new Error("Browser storage is unavailable") });
const attemptDeviceStorageAccess = <A>(evaluate: () => A) =>
	Effect.try({
		try: evaluate,
		catch: (cause) =>
			cause instanceof DeviceStorageAccessError ? cause : new DeviceStorageAccessError({ cause }),
	});
const isQuotaExceededError = (cause: unknown) =>
	cause instanceof DOMException && cause.name === "QuotaExceededError";
const keysWithPrefix = (storage: BrowserStorage, prefix: string) =>
	Array.from({ length: storage.length }, (_, index) => storage.key(index) ?? "").filter((key) =>
		key.startsWith(prefix),
	);

const readList = <A>(
	storage: undefined | BrowserStorage,
	key: string,
	decode: (value: string) => Option.Option<readonly A[]>,
): readonly A[] => {
	try {
		const value = storage?.getItem(key);
		return value === null || value === undefined ? [] : Option.getOrElse(decode(value), () => []);
	} catch {
		return [];
	}
};

const writeList = <A, E>(
	storage: undefined | BrowserStorage,
	key: string,
	items: readonly A[],
	encode: (items: readonly A[]) => Effect.Effect<string, E>,
) =>
	encode(items).pipe(
		Effect.flatMap((encoded) =>
			bestEffort(false, () => {
				if (!storage) {
					return false;
				}
				if (items.length === 0) {
					storage.removeItem(key);
				} else {
					storage.setItem(key, encoded);
				}
				return true;
			}),
		),
		Effect.orElseSucceed(() => false),
	);

const readPendingActions = (storage: undefined | BrowserStorage, scope: ApiScope) =>
	readList(storage, pendingActionsKey(scope), decodePendingActions);

const writePendingActions = (
	storage: undefined | BrowserStorage,
	scope: ApiScope,
	actions: readonly PendingAction[],
) => writeList(storage, pendingActionsKey(scope), actions, encodePendingActions);

const liveActionDrafts = (storage: undefined | BrowserStorage, scope: ApiScope, now: number) =>
	readList(storage, actionDraftsKey(scope), decodeActionDrafts).filter(
		({ savedAt }) => savedAt <= now && now - savedAt < ACTION_DRAFT_LIFETIME,
	);

const replaceActionDraft = (
	storage: undefined | BrowserStorage,
	scope: ApiScope,
	shortcutId: string,
	draft: null | ActionDraft,
) =>
	Effect.flatMap(Clock.currentTimeMillis, (now) =>
		writeList(
			storage,
			actionDraftsKey(scope),
			[
				...liveActionDrafts(storage, scope, now).filter(
					(stored) => stored.shortcutId !== shortcutId,
				),
				...(draft === null ? [] : [{ ...draft, savedAt: now }]),
			],
			encodeActionDrafts,
		),
	).pipe(Effect.asVoid);

const makeStorage = (storage: undefined | BrowserStorage): ClientStorage["Service"] => {
	const permissions = createPluginPermissions(storage);
	return {
		permissions,
		clearServerSelection: Effect.sync(() => storage?.removeItem(SERVER_SELECTION_KEY)),
		remove: (keys) => Effect.sync(() => keys.forEach((key) => storage?.removeItem(key))),
		getPendingActions: (scope) => bestEffort([], () => readPendingActions(storage, scope)),
		keepActionDraft: (scope, draft) => replaceActionDraft(storage, scope, draft.shortcutId, draft),
		discardActionDraft: (scope, shortcutId) => replaceActionDraft(storage, scope, shortcutId, null),
		setServerSelection: (origin) =>
			Effect.sync(() => storage?.setItem(SERVER_SELECTION_KEY, origin)),
		setThemePreference: (preference) =>
			Effect.sync(() => storage?.setItem(THEME_PREFERENCE_KEY, preference)),
		saveDeletionProof: (scope, proof) =>
			bestEffort(undefined, () => storage?.setItem(proofKey(scope), proof)),
		dismissUpgradeNotice: (scope) =>
			bestEffort(undefined, () => storage?.setItem(upgradeNoticeKey(scope), "dismissed")),
		documentSent: (scope, fingerprint) =>
			bestEffort(false, () => readSentDocuments(storage, scope).includes(fingerprint)),
		getUpgradeNoticeDismissed: (scope) =>
			bestEffort(false, () => storage?.getItem(upgradeNoticeKey(scope)) === "dismissed"),
		setRememberedProvider: (scope, schemaKey, providerId) =>
			Effect.sync(() => storage?.setItem(rememberedProviderKey(scope, schemaKey), providerId)),
		getInterfaceLocale: bestEffort(null, () => {
			const value = storage?.getItem(INTERFACE_LOCALE_KEY);
			return isLocaleTag(value) ? value : null;
		}),
		getThemePreference: Effect.sync(() => {
			const value = storage?.getItem(THEME_PREFERENCE_KEY);
			return isThemePreference(value) ? value : "system";
		}),
		setInterfaceLocale: (locale) =>
			bestEffort(undefined, () =>
				locale === null
					? storage?.removeItem(INTERFACE_LOCALE_KEY)
					: storage?.setItem(INTERFACE_LOCALE_KEY, locale),
			),
		getRememberedProvider: (scope, schemaKey) =>
			Effect.sync(() => {
				const value = storage?.getItem(rememberedProviderKey(scope, schemaKey));
				return isSandboxProviderId(value) ? value : null;
			}),
		getActionDraft: (scope, shortcutId) =>
			Effect.map(
				Clock.currentTimeMillis,
				(now) =>
					liveActionDrafts(storage, scope, now).find((draft) => draft.shortcutId === shortcutId) ??
					null,
			),
		removeDeviceStorageValue: (scope, pluginId, key) => {
			if (!storage) {
				return Effect.fail(unavailableDeviceStorageError());
			}
			return attemptDeviceStorageAccess(() =>
				storage.removeItem(deviceStorageKey(scope, pluginId, key)),
			);
		},
		getServerSelection: Effect.sync(() => {
			const value = storage?.getItem(SERVER_SELECTION_KEY);
			if (value === null || value === undefined) {
				return null;
			}
			const result = parseServerSelection(value);
			return result.ok ? result.origin : null;
		}),
		retainPendingAction: (scope, action) =>
			Effect.suspend(() =>
				writePendingActions(storage, scope, [
					...readPendingActions(storage, scope).filter(
						({ idempotencyKey }) => idempotencyKey !== action.idempotencyKey,
					),
					action,
				]),
			),
		releasePendingAction: (scope, idempotencyKey) =>
			Effect.suspend(() =>
				writePendingActions(
					storage,
					scope,
					readPendingActions(storage, scope).filter(
						(action) => action.idempotencyKey !== idempotencyKey,
					),
				),
			).pipe(Effect.asVoid),
		setRecentDestinations: (scope, destinations) =>
			encodeRecentDestinations(destinations).pipe(
				Effect.flatMap((encoded) =>
					bestEffort(undefined, () => storage?.setItem(recentDestinationsKey(scope), encoded)),
				),
				Effect.orElseSucceed(() => undefined),
			),
		getRecentDestinations: (scope) =>
			bestEffort([], () => {
				const value = storage?.getItem(recentDestinationsKey(scope));
				if (value === null || value === undefined) {
					return [];
				}
				return Option.getOrElse(decodeRecentDestinations(value), () => []);
			}),
		setDeviceState: (state) =>
			encodeDeviceState(state).pipe(
				Effect.mapError(deviceStateAccessError),
				Effect.flatMap((encoded) =>
					Effect.try({
						catch: deviceStateAccessError,
						try: () => storage?.setItem(DEVICE_STATE_KEY, encoded),
					}),
				),
			),
		getDeviceState: Effect.try({
			catch: deviceStateAccessError,
			try: () => storage?.getItem(DEVICE_STATE_KEY),
		}).pipe(
			Effect.flatMap((value) =>
				value === null || value === undefined
					? Effect.succeed(emptyDeviceState)
					: decodeDeviceState(value).pipe(Effect.mapError(deviceStateAccessError)),
			),
		),
		deletionProofs: (origin) =>
			bestEffort([], () => {
				if (!storage) {
					return [];
				}
				const prefix = proofPrefix(origin);
				return keysWithPrefix(storage, prefix).flatMap((key) => {
					const proof = storage.getItem(key);
					return proof ? [{ proof, userId: key.slice(prefix.length) }] : [];
				});
			}),
		setDocumentSent: (scope, fingerprint, sent) =>
			bestEffort([], () =>
				readSentDocuments(storage, scope).filter((kept) => kept !== fingerprint),
			).pipe(
				Effect.flatMap((others) =>
					encodeSentDocuments(
						sent ? [fingerprint, ...others].slice(0, SENT_DOCUMENTS_KEPT) : others,
					),
				),
				Effect.flatMap((encoded) =>
					bestEffort(undefined, () => storage?.setItem(sentDocumentsKey(scope), encoded)),
				),
				Effect.orElseSucceed(() => undefined),
			),
		getDeviceStorageValue: (scope, pluginId, key) => {
			if (!storage) {
				return Effect.fail(unavailableDeviceStorageError());
			}
			return attemptDeviceStorageAccess(() => {
				const value = storage.getItem(deviceStorageKey(scope, pluginId, key));
				if (value === null) {
					return null;
				}
				const decoded = decodeDeviceStorageValue(value);
				if (Option.isNone(decoded)) {
					throw new DeviceStorageAccessError({
						cause: new Error("Stored plugin value is invalid"),
					});
				}
				return decoded.value;
			});
		},
		clearAccountStorage: (scope) =>
			bestEffort(false, () => {
				permissions.clear(scope);
				writeJournalDraft(journalDraftKey(scope), "");
				if (storage) {
					clearTrackerDrafts(storage, scope);
					storage.removeItem(upgradeNoticeKey(scope));
					storage.removeItem(sentDocumentsKey(scope));
					for (const key of keysWithPrefix(storage, rememberedProviderKey(scope, ""))) {
						storage.removeItem(key);
					}
					for (const key of [recentDestinationsKey, pendingActionsKey, actionDraftsKey]) {
						const root = key(scope, null);
						storage.removeItem(root);
						for (const stored of keysWithPrefix(storage, root + ":app:")) {
							storage.removeItem(stored);
						}
					}
					keysWithPrefix(storage, deviceStorageOwnerPrefix(scope.serverUrl, scope.userId)).forEach(
						(key) => storage.removeItem(key),
					);
				}
				return true;
			}).pipe(
				Effect.flatMap((cleared) =>
					clearQueuedPhotos(scope).pipe(
						Effect.andThen(
							cleared
								? bestEffort(undefined, () => storage?.removeItem(proofKey(scope)))
								: Effect.void,
						),
						Effect.ignore,
					),
				),
			),
		setDeviceStorageValue: (scope, pluginId, key, value) => {
			if (!storage) {
				return Effect.fail(unavailableDeviceStorageError());
			}
			const entry = deviceStorageKey(scope, pluginId, key);
			const owner = deviceStorageOwnerPrefix(scope.serverUrl, scope.userId, pluginId);
			const entryBytes = (storedKey: string, encoded: string) =>
				utf8ByteLength(storedKey.slice(owner.length)) + utf8ByteLength(encoded);
			return encodeDeviceStorageValue(value).pipe(
				Effect.mapError((cause) => new DeviceStorageAccessError({ cause })),
				// Counting and writing in one synchronous step keeps this tab's writes from racing the bound.
				Effect.flatMap((encoded) =>
					Effect.try({
						catch: (cause) =>
							isQuotaExceededError(cause)
								? new DeviceStorageQuotaError()
								: new DeviceStorageAccessError({ cause }),
						try: () => {
							const used = keysWithPrefix(storage, owner)
								.filter((storedKey) => storedKey !== entry)
								.reduce(
									(total, storedKey) =>
										total + entryBytes(storedKey, storage.getItem(storedKey) ?? ""),
									0,
								);
							if (used + entryBytes(entry, encoded) > DEVICE_STORAGE_PLUGIN_MAX_BYTES) {
								return false;
							}
							storage.setItem(entry, encoded);
							return true;
						},
					}),
				),
				Effect.flatMap((stored) =>
					stored ? Effect.void : Effect.fail(new DeviceStorageQuotaError()),
				),
			);
		},
	};
};

export class ClientStorage extends Context.Service<
	ClientStorage,
	{
		readonly clearServerSelection: Effect.Effect<void>;
		/** The last interface locale preference the server returned, to paint in it before it loads again. */
		readonly getInterfaceLocale: Effect.Effect<null | string>;
		readonly getThemePreference: Effect.Effect<ThemePreference>;
		readonly getServerSelection: Effect.Effect<null | ServerOrigin>;
		readonly permissions: ReturnType<typeof createPluginPermissions>;
		readonly remove: (keys: readonly string[]) => Effect.Effect<void>;
		readonly clearAccountStorage: (scope: ApiScope) => Effect.Effect<void>;
		readonly dismissUpgradeNotice: (scope: ApiScope) => Effect.Effect<void>;
		readonly setServerSelection: (origin: ServerOrigin) => Effect.Effect<void>;
		readonly getDeviceState: Effect.Effect<DeviceState, DeviceStateAccessError>;
		readonly setInterfaceLocale: (locale: null | string) => Effect.Effect<void>;
		readonly getUpgradeNoticeDismissed: (scope: ApiScope) => Effect.Effect<boolean>;
		readonly setThemePreference: (preference: ThemePreference) => Effect.Effect<void>;
		readonly saveDeletionProof: (scope: ApiScope, proof: string) => Effect.Effect<void>;
		readonly keepActionDraft: (scope: ApiScope, draft: ActionDraft) => Effect.Effect<void>;
		/** Whether the server was sent this query document, and may still hold it. */
		readonly documentSent: (scope: ApiScope, fingerprint: string) => Effect.Effect<boolean>;
		readonly getPendingActions: (scope: ApiScope) => Effect.Effect<readonly PendingAction[]>;
		readonly discardActionDraft: (scope: ApiScope, shortcutId: string) => Effect.Effect<void>;
		readonly setDeviceState: (state: DeviceState) => Effect.Effect<void, DeviceStateAccessError>;
		readonly releasePendingAction: (scope: ApiScope, idempotencyKey: string) => Effect.Effect<void>;
		readonly getRecentDestinations: (
			scope: ApiScope,
		) => Effect.Effect<readonly RecentDestination[]>;
		/** Keeps an action until its outcome is known; false when this device cannot keep it. */
		readonly retainPendingAction: (
			scope: ApiScope,
			action: PendingAction,
		) => Effect.Effect<boolean>;
		/** An unsent entry for a shortcut, kept briefly so a reload can resume it. */
		readonly getActionDraft: (
			scope: ApiScope,
			shortcutId: string,
		) => Effect.Effect<null | ActionDraft>;
		readonly getRememberedProvider: (
			scope: ApiScope,
			schemaKey: string,
		) => Effect.Effect<null | ProviderId>;
		readonly setDocumentSent: (
			scope: ApiScope,
			fingerprint: string,
			sent: boolean,
		) => Effect.Effect<void>;
		readonly setRecentDestinations: (
			scope: ApiScope,
			destinations: readonly RecentDestination[],
		) => Effect.Effect<void>;
		readonly setRememberedProvider: (
			scope: ApiScope,
			schemaKey: string,
			providerId: ProviderId,
		) => Effect.Effect<void>;
		readonly deletionProofs: (
			origin: ServerOrigin,
		) => Effect.Effect<ReadonlyArray<{ readonly proof: string; readonly userId: string }>>;
		readonly removeDeviceStorageValue: (
			scope: ApiScope,
			pluginId: PluginId,
			key: string,
		) => Effect.Effect<void, DeviceStorageAccessError>;
		readonly getDeviceStorageValue: (
			scope: ApiScope,
			pluginId: PluginId,
			key: string,
		) => Effect.Effect<null | JsonValue, DeviceStorageAccessError>;
		readonly setDeviceStorageValue: (
			scope: ApiScope,
			pluginId: PluginId,
			key: string,
			value: JsonValue,
		) => Effect.Effect<void, DeviceStorageQuotaError | DeviceStorageAccessError>;
	}
>()("@ryot-io/kernel-client/persistence/storage/ClientStorage") {
	static readonly layer = Layer.effect(
		this,
		Effect.sync(() => makeStorage(browserStorage())),
	);
}

export const clientStorageLayer = (storage: undefined | BrowserStorage) =>
	Layer.succeed(ClientStorage, makeStorage(storage));
