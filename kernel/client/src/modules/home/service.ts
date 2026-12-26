import { SubmissionExpired } from "@ryot-io/contract/errors";
import type { UsagePlace } from "@ryot-io/contract/modules/account/usage";
import {
	type ApplicationActionReference,
	ApplicationActionUnavailable,
	ApplicationConflict,
	type ApplicationShortcut,
	type InvokeApplicationAction,
	type ReplaceApplicationHome,
} from "@ryot-io/contract/modules/applications/schemas";
import { TrackerPhotos } from "@ryot-io/contract/modules/applications/trackers";
import { PluginOperationRejected } from "@ryot-io/contract/modules/plugins/schemas";
import type { Message } from "@ryot-io/i18n/message";
import { Cause, Effect, Exit, Schema } from "effect";

import { AuthenticatedApiError, isDemoOperationProtectedError } from "#/api/authenticated";
import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelOperationContext,
	runHostGroup,
} from "#/host-services";
import { demoProtectionMessage } from "#/modules/demo-protection";
import { offerSetupChange } from "#/modules/setup-changes/service";
import { type ActionDraft, ClientStorage } from "#/persistence/storage";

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

export const homeQuery = defineKernelQuery(
	({ hostServices }) =>
		runHostGroup(hostServices, "applications", (group) => group.get()).pipe(
			Effect.mapError((cause) => new HomeLoadError({ cause })),
		),
	{ cancelOnUnmount: true },
);

export const actionOptionsQuery = defineKernelQuery(
	({ input, hostServices }: KernelOperationContext<ApplicationActionReference>) =>
		runHostGroup(hostServices, "applications", (group) =>
			group.actionOptions({ query: input }),
		).pipe(
			Effect.catchIf(isUnavailable, () => Effect.succeed(null)),
			Effect.mapError((cause) => new HomeLoadError({ cause })),
		),
	{ cancelOnUnmount: true },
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

export const photoJournalQuery = defineKernelQuery(
	({ input, hostServices }: KernelOperationContext<readonly string[]>) =>
		Effect.forEach(
			input,
			(trackerId) =>
				runHostGroup(hostServices, "applications", (group) =>
					group.trackerPage({ query: { trackerId } }),
				),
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
	{ cancelOnUnmount: true },
);

export const editHomeMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<typeof ReplaceApplicationHome.Type>) =>
		runHostGroup(hostServices, "applications", (group) =>
			group.replaceHome({ payload: input }),
		).pipe(
			Effect.tap(() => client.mutationCompleted.refresh),
			Effect.tap(({ latestChange }) => offerSetupChange(hostServices, latestChange)),
		),
);

type Entry = typeof InvokeApplicationAction.Type;

class LogEntryError extends Schema.TaggedError<LogEntryError, { readonly brand: unique symbol }>()(
	"LogEntryError",
	{ kept: Schema.Boolean, cause: Schema.Unknown },
) {}

export const pendingEntriesQuery = defineKernelQuery(
	({ hostServices }) =>
		hostServices.runtime.runSync(ClientStorage).getPendingActions(hostServices.scope),
	{ cancelOnUnmount: true },
);

export const logEntryMutation = defineKernelMutation(
	({
		client,
		hostServices,
		input: { entry, place },
	}: KernelOperationContext<{ readonly entry: Entry; readonly place?: undefined | UsagePlace }>) =>
		Effect.gen(function* () {
			const storage = hostServices.runtime.runSync(ClientStorage);
			const kept = yield* storage.retainPendingAction(hostServices.scope, entry);
			const placed = { ...hostServices, scope: { ...hostServices.scope, place } };
			const exit = yield* runHostGroup(placed, "applications", (group) =>
				group.invokeAction({ payload: entry }),
			).pipe(Effect.exit);
			if (Exit.isFailure(exit)) {
				const cause = Cause.squash(exit.cause);
				if (logFailure(cause).kind !== "unknown") {
					yield* storage.releasePendingAction(hostServices.scope, entry.idempotencyKey);
				}
				return yield* new LogEntryError({ kept, cause });
			}
			yield* storage.releasePendingAction(hostServices.scope, entry.idempotencyKey);
			yield* client.mutationCompleted.refresh;
			return exit.value;
		}),
);

export const dismissPendingEntryMutation = defineKernelMutation(
	({ input, hostServices }: KernelOperationContext<string>) =>
		hostServices.runtime.runSync(ClientStorage).releasePendingAction(hostServices.scope, input),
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

export const logDraftQuery = defineKernelQuery(
	({ input, hostServices }: KernelOperationContext<string>) =>
		hostServices.runtime.runSync(ClientStorage).getActionDraft(hostServices.scope, input),
	{ cancelOnUnmount: true },
);

export const logDraftMutation = defineKernelMutation(
	({ input, hostServices }: KernelOperationContext<ActionDraft>) => {
		const storage = hostServices.runtime.runSync(ClientStorage);
		return input.value.trim() === ""
			? storage.discardActionDraft(hostServices.scope, input.shortcutId)
			: storage.keepActionDraft(hostServices.scope, input);
	},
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
