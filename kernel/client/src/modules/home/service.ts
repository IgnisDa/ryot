import { SubmissionExpired } from "@ryot-io/contract/errors";
import {
	type ApplicationActionOptions,
	type ApplicationActionReference,
	ApplicationActionUnavailable,
	ApplicationConflict,
	type ApplicationHome,
	type ApplicationHomeState,
	type ApplicationShortcut,
	type InvokeApplicationAction,
	type ReplaceApplicationHome,
} from "@ryot-io/contract/modules/applications/schemas";
import { TrackerPhotos } from "@ryot-io/contract/modules/applications/trackers";
import { PluginOperationRejected } from "@ryot-io/contract/modules/plugins/schemas";
import type { Message } from "@ryot-io/i18n/message";
import { createRyotHostMutation, createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";
import { Cause, Effect, Exit, Schema } from "effect";

import { ApplicationsApi } from "#/api/applications";
import { AuthenticatedApiError, isDemoOperationProtectedError } from "#/api/authenticated";
import { KernelHostServices } from "#/host-services";
import { demoProtectionMessage } from "#/modules/demo-protection";
import { offerSetupChange } from "#/modules/setup-changes/service";
import { type ActionDraft, ClientStorage } from "#/persistence/storage";

type Home = typeof ApplicationHome.Type;
type ActionOptions = typeof ApplicationActionOptions.Type;

class HomeLoadError extends Schema.TaggedError<HomeLoadError, { readonly brand: unique symbol }>()(
	"HomeLoadError",
	{ cause: Schema.Unknown },
) {}

const causeOf = (error: unknown) =>
	error instanceof AuthenticatedApiError ? error.cause : undefined;

const isUnavailable = (error: unknown) => Schema.is(ApplicationActionUnavailable)(causeOf(error));

export const sameAction = (left: ApplicationActionReference, right: ApplicationActionReference) =>
	left.packageId === right.packageId &&
	left.installationId === right.installationId &&
	left.operationSlug === right.operationSlug;

export const homeQuery = createRyotHostQuery<void, Home, KernelHostServices, HomeLoadError>(
	({ hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.get(hostServices.scope)
			.pipe(Effect.mapError((cause) => new HomeLoadError({ cause }))),
	{ cancelOnUnmount: true, hostServices: KernelHostServices },
);

export const actionOptionsQuery = createRyotHostQuery<
	ApplicationActionReference,
	null | ActionOptions,
	KernelHostServices,
	HomeLoadError
>(
	({ input, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.actionOptions(hostServices.scope, { query: input })
			.pipe(
				Effect.catchIf(isUnavailable, () => Effect.succeed(null)),
				Effect.mapError((cause) => new HomeLoadError({ cause })),
			),
	{ cancelOnUnmount: true, hostServices: KernelHostServices },
);

export type JournalPhoto = {
	readonly key: string;
	readonly href: string;
	readonly title: string;
	readonly occurredAt: string;
	readonly ids: readonly string[];
	readonly localDate: string | undefined;
};

const isPhotos = Schema.is(TrackerPhotos);

export const photoJournalQuery = createRyotHostQuery<
	readonly string[],
	readonly JournalPhoto[],
	KernelHostServices,
	HomeLoadError
>(
	({ input, hostServices }) =>
		Effect.forEach(
			input,
			(trackerId) =>
				hostServices.runtime
					.runSync(ApplicationsApi)
					.trackerPage(hostServices.scope, { query: { trackerId } }),
			{ concurrency: 4 },
		).pipe(
			Effect.mapBoth({
				onFailure: (cause) => new HomeLoadError({ cause }),
				onSuccess: (pages) =>
					pages
						.flatMap((page, index) =>
							page.entries.map((entry) => ({ entry, trackerId: input[index] })),
						)
						.flatMap(({ entry, trackerId }) => {
							const ids = Object.values(entry.answers).flatMap((answer) =>
								isPhotos(answer) ? answer.ids : [],
							);
							return ids.length === 0
								? []
								: [
										{
											ids,
											key: `t:${entry.id}`,
											title: entry.itemName,
											localDate: entry.localDate,
											occurredAt: entry.occurredAt,
											href: `/trackers/${trackerId}?entry=${entry.id}`,
										},
									];
						})
						.sort((left, right) => Date.parse(right.occurredAt) - Date.parse(left.occurredAt)),
			}),
		),
	{ cancelOnUnmount: true, hostServices: KernelHostServices },
);

export const editHomeMutation = createRyotHostMutation<
	typeof ReplaceApplicationHome.Type,
	ApplicationHomeState,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.replaceHome(hostServices.scope, { payload: input })
			.pipe(
				Effect.tap(() => client.mutationCompleted.refresh),
				Effect.tap(({ latestChange }) => offerSetupChange(hostServices, latestChange)),
			),
	{ hostServices: KernelHostServices },
);

type Entry = typeof InvokeApplicationAction.Type;

class LogEntryError extends Schema.TaggedError<LogEntryError, { readonly brand: unique symbol }>()(
	"LogEntryError",
	{ kept: Schema.Boolean, cause: Schema.Unknown },
) {}

export const pendingEntriesQuery = createRyotHostQuery<
	void,
	readonly Entry[],
	KernelHostServices,
	never
>(
	({ hostServices }) =>
		hostServices.runtime.runSync(ClientStorage).getPendingActions(hostServices.scope),
	{ cancelOnUnmount: true, hostServices: KernelHostServices },
);

export const logEntryMutation = createRyotHostMutation<
	Entry,
	unknown,
	KernelHostServices,
	LogEntryError
>(
	({ input, client, hostServices }) =>
		Effect.gen(function* () {
			const storage = hostServices.runtime.runSync(ClientStorage);
			const kept = yield* storage.retainPendingAction(hostServices.scope, input);
			const exit = yield* hostServices.runtime
				.runSync(ApplicationsApi)
				.invokeAction(hostServices.scope, { payload: input })
				.pipe(Effect.exit);
			if (Exit.isFailure(exit)) {
				const cause = Cause.squash(exit.cause);
				if (logFailure(cause).kind !== "unknown") {
					yield* storage.releasePendingAction(hostServices.scope, input.idempotencyKey);
				}
				return yield* new LogEntryError({ kept, cause });
			}
			yield* storage.releasePendingAction(hostServices.scope, input.idempotencyKey);
			yield* client.mutationCompleted.refresh;
			return exit.value;
		}),
	{ hostServices: KernelHostServices },
);

export const dismissPendingEntryMutation = createRyotHostMutation<
	string,
	void,
	KernelHostServices,
	never
>(
	({ input, hostServices }) =>
		hostServices.runtime.runSync(ClientStorage).releasePendingAction(hostServices.scope, input),
	{ hostServices: KernelHostServices },
);

export const draftOrigin = (shortcut: ApplicationShortcut, pin: Entry["pin"]) =>
	JSON.stringify([
		shortcut.action.packageId,
		shortcut.action.installationId,
		shortcut.action.operationSlug,
		shortcut.optionId,
		pin.revisionId,
		pin.configRevisionId,
	]);

export const logDraftQuery = createRyotHostQuery<
	string,
	null | ActionDraft,
	KernelHostServices,
	never
>(
	({ input, hostServices }) =>
		hostServices.runtime.runSync(ClientStorage).getActionDraft(hostServices.scope, input),
	{ cancelOnUnmount: true, hostServices: KernelHostServices },
);

export const logDraftMutation = createRyotHostMutation<
	ActionDraft,
	void,
	KernelHostServices,
	never
>(
	({ input, hostServices }) => {
		const storage = hostServices.runtime.runSync(ClientStorage);
		return input.value.trim() === ""
			? storage.discardActionDraft(hostServices.scope, input.shortcutId)
			: storage.keepActionDraft(hostServices.scope, input);
	},
	{ hostServices: KernelHostServices },
);

export type HomeEditFailure = "changed" | "expired" | "unknown" | "unavailable";

export const homeEditFailure = (error: unknown): HomeEditFailure => {
	const cause = causeOf(error);
	if (Schema.is(ApplicationConflict)(cause)) {
		return cause.reason.code === "submission-key-conflict" ? "unknown" : "changed";
	}
	if (Schema.is(ApplicationActionUnavailable)(cause)) {
		return "unavailable";
	}
	return Schema.is(SubmissionExpired)(cause) ? "expired" : "unknown";
};

export type LogFailure =
	| { readonly kind: "unknown" }
	| { readonly kind: "expired" }
	| { readonly kind: "unavailable" }
	| { readonly reason: Message; readonly kind: "rejected" };

export const logFailure = (error: unknown): LogFailure => {
	const cause = causeOf(error);
	if (Schema.is(PluginOperationRejected)(cause)) {
		return { kind: "rejected", reason: cause.reason };
	}
	if (isDemoOperationProtectedError(error)) {
		return { kind: "rejected", reason: demoProtectionMessage };
	}
	if (Schema.is(ApplicationActionUnavailable)(cause)) {
		return { kind: "unavailable" };
	}
	return Schema.is(SubmissionExpired)(cause) ? { kind: "expired" } : { kind: "unknown" };
};
