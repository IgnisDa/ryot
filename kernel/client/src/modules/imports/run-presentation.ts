import type {
	IngestionActivity,
	IngestionBlockReason,
	IngestionSummary,
} from "@ryot-io/contract/modules/imports/ingestion";
import type {
	ImportRunFailureReason,
	ImportRunStatus,
} from "@ryot-io/contract/modules/imports/schemas";
import { identityTupleKey } from "@ryot-io/contract/modules/plugins/references";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import type { Formatters } from "@ryot-io/i18n/formatters";
import type { DisplayText, Message } from "@ryot-io/i18n/message";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { entitlementRequiredMessage } from "@ryot-io/plugin-ui-sdk";
import type { ImportRunSummary } from "@ryot-io/ryotql-recipes/import-runs";
import { Match } from "effect";

import { isTerminalRunStatus } from "#/modules/ui/run/run-status";

type Translate = (message: Message) => Text;

type RunCounts = Pick<ImportRunSummary, "summary">;

type ImportRunFailureNotice = { readonly label: Message; readonly detail: Message };

const stoppedEarly = {
	label: kernelMessage("client.imports.failure.stopped-early.label"),
	detail: kernelMessage("client.imports.failure.stopped-early.detail"),
} as const;

export const canDeleteImportRun = (status: ImportRunStatus) =>
	status === "completed" || status === "failed" || status === "cancelled" || status === "expired";

export const canCancelImportRun = (status: ImportRunStatus) =>
	status === "pending" || status === "blocked" || status === "running";

export const importRunCancelConfirmation = (phrase: string) =>
	kernelMessage("client.imports.cancel-confirmation", { phrase });

export const ingestionOutcomes = [
	"created",
	"updated",
	"unchanged",
	"skipped",
	"unsuccessful",
] as const;

export const recordedIngestionSummary = (summary: IngestionSummary) =>
	summary.filter(({ counts }) => ingestionOutcomes.some((outcome) => counts[outcome] > 0));

const wholeCount = (value: number) => Math.max(Math.round(value), 0);

export const ingestionActivityProgressText = (t: Translate, activity: IngestionActivity) =>
	t(
		activity.exactTotal === null || activity.exactTotal === 0
			? kernelMessage("client.imports.activity.count", {
					unit: activity.unit,
					count: wholeCount(activity.completed),
				})
			: kernelMessage("client.imports.activity.of-total", {
					unit: activity.unit,
					total: wholeCount(activity.exactTotal),
					completed: wholeCount(activity.completed),
				}),
	);

const ingestionSummaryLabel = (t: Translate, formatters: Formatters, summary: IngestionSummary) =>
	formatters
		.list()
		.format(
			summary.map(({ unit, counts }) =>
				t(
					kernelMessage("client.imports.summary-unit", {
						unit,
						outcomes: formatters
							.list({ type: "unit" })
							.format(
								ingestionOutcomes
									.filter((outcome) => counts[outcome] > 0)
									.map((outcome) =>
										t(
											kernelMessage("client.imports.report.outcome", {
												outcome,
												count: counts[outcome],
											}),
										),
									),
							),
					}),
				),
			),
		);

const importRunCountsLabel = (
	t: Translate,
	formatters: Formatters,
	run: RunCounts & Pick<ImportRunSummary, "status">,
) => {
	const recorded = recordedIngestionSummary(run.summary);
	if (recorded.length > 0) {
		return ingestionSummaryLabel(t, formatters, recorded);
	}
	return t(
		kernelMessage(
			isTerminalRunStatus(run.status)
				? "client.imports.no-outcomes"
				: "client.imports.no-outcomes-yet",
		),
	);
};

type SetupScope = null | "user" | "system";

const setupStepMessage = (
	reasons: readonly [IngestionBlockReason, IngestionBlockReason?],
	scope: undefined | SetupScope,
	connectionLabel: undefined | DisplayText,
): Message => {
	const [reason, paired] = reasons;
	if (reason.code === "connection-required") {
		return connectionLabel === undefined
			? kernelMessage("client.imports.block.account-required")
			: kernelMessage("client.imports.block.connection-required", { label: connectionLabel });
	}
	return paired === undefined
		? kernelMessage("client.imports.block.setting-required", {
				scope: scope ?? "none",
				key: reason.label ?? reason.key,
			})
		: kernelMessage("client.imports.block.settings-required", {
				scope: scope ?? "none",
				first: reason.label ?? reason.key,
				second: paired.label ?? paired.key,
			});
};

/** What people still have to set up, with a provider's OAuth client ID and secret as one step. */
export const ingestionSetupSteps = (
	reasons: readonly IngestionBlockReason[],
	scope?: SetupScope,
	settings?: PropertySchema,
) => {
	const steps: Array<[IngestionBlockReason, IngestionBlockReason?]> = [];
	for (const reason of reasons) {
		const previous = steps.at(-1);
		if (
			previous?.length === 1 &&
			reason.code === "oauth-client-required" &&
			previous[0].code === reason.code
		) {
			previous.push(reason);
		} else {
			steps.push([reason]);
		}
	}
	return steps.map((step) => ({
		key: `${step[0].code}:${step[0].key}`,
		message: setupStepMessage(step, scope, settings?.fields[step[0].key]?.label),
	}));
};

/** The first setup step and how many more remain, or `fallback` when none are known. */
export const ingestionBlockReasonsMessage = (
	reasons: readonly IngestionBlockReason[],
	fallback: Message,
	scope?: SetupScope,
): Message => {
	const steps = ingestionSetupSteps(reasons, scope);
	const first = steps.at(0);
	return first === undefined
		? fallback
		: kernelMessage("client.imports.block.reasons", {
				first: first.message,
				remaining: steps.length - 1,
			});
};

/** What went wrong in the words of the plugin that ran, when it said. */
export const importRunFailureDetail = (reason: null | ImportRunFailureReason) =>
	reason !== null && "detail" in reason ? reason.detail : undefined;

export const importRunFailureNotice = (
	reason: null | ImportRunFailureReason,
): ImportRunFailureNotice => {
	if (reason === null) {
		return stoppedEarly;
	}
	return Match.value(reason).pipe(
		Match.when({ code: "captured-input-unavailable" }, () => ({
			detail: kernelMessage("client.imports.failure.captured-input.detail"),
			label: kernelMessage("client.imports.failure.captured-input-unavailable.label"),
		})),
		Match.when({ code: "captured-input-corrupt" }, () => ({
			detail: kernelMessage("client.imports.failure.captured-input.detail"),
			label: kernelMessage("client.imports.failure.captured-input-corrupt.label"),
		})),
		Match.when({ code: "source-fetch-failed" }, () => ({
			label: kernelMessage("client.imports.failure.source-fetch-failed.label"),
			detail: kernelMessage("client.imports.failure.source-fetch-failed.detail"),
		})),
		Match.when({ code: "input-transformation-failed" }, () => ({
			label: kernelMessage("client.imports.failure.input-transformation-failed.label"),
			detail: kernelMessage("client.imports.failure.input-transformation-failed.detail"),
		})),
		Match.when({ code: "provider-resolution-failed" }, () => stoppedEarly),
		Match.when({ code: "provider-details-failed" }, () => stoppedEarly),
		Match.when({ code: "event-policy-failed" }, () => stoppedEarly),
		Match.when({ code: "database-commit-failed" }, () => stoppedEarly),
		Match.when({ code: "integration-not-found" }, () => ({
			label: kernelMessage("client.imports.failure.integration-not-found.label"),
			detail: kernelMessage("client.imports.failure.integration-not-found.detail"),
		})),
		Match.when({ code: "integration-disabled" }, () => ({
			label: kernelMessage("client.imports.failure.integration-disabled.label"),
			detail: kernelMessage("client.imports.failure.integration-disabled.detail"),
		})),
		Match.when({ code: "integrations-disabled" }, () => ({
			label: kernelMessage("client.imports.failure.integrations-disabled.label"),
			detail: kernelMessage("client.imports.failure.integrations-disabled.detail"),
		})),
		Match.when({ code: "entitlement-required" }, ({ entitlement }) => ({
			detail: entitlementRequiredMessage(entitlement),
			label: kernelMessage("ui.entitlement.required-title", { entitlement }),
		})),
		Match.when({ code: "queue-unavailable" }, () => stoppedEarly),
		Match.when({ code: "installation-unavailable" }, () => ({
			label: kernelMessage("client.pages.host.unavailable-title"),
			detail: kernelMessage("client.imports.failure.installation-unavailable.detail"),
		})),
		Match.when({ code: "package-identity-conflict" }, () => ({
			label: kernelMessage("client.imports.failure.package-identity-conflict.label"),
			detail: kernelMessage("client.imports.failure.package-identity-conflict.detail"),
		})),
		Match.when({ code: "unexpected-failure" }, () => stoppedEarly),
		Match.exhaustive,
	);
};

export const importRunOutcomeLabel = (
	t: Translate,
	formatters: Formatters,
	run: RunCounts & Pick<ImportRunSummary, "status" | "failureReason">,
) => {
	if (run.status === "failed") {
		return t(
			kernelMessage("client.imports.outcome.failed", {
				counts: importRunCountsLabel(t, formatters, run),
				label:
					importRunFailureDetail(run.failureReason) ??
					importRunFailureNotice(run.failureReason).label,
			}),
		);
	}
	if (run.status === "cancelled") {
		return t(
			kernelMessage("client.imports.outcome.cancelled", {
				counts: importRunCountsLabel(t, formatters, run),
			}),
		);
	}
	if (run.status === "blocked") {
		return t(kernelMessage("client.ui.run.status", { status: run.status }));
	}
	if (run.status === "expired") {
		return t(kernelMessage("client.imports.outcome.setup-expired"));
	}
	return importRunCountsLabel(t, formatters, run);
};

export const importRunDeleteConfirmation = () =>
	kernelMessage("client.imports.delete-confirmation");

export const importRunSourceKey = (installationId: null | string, slug: string) =>
	identityTupleKey(installationId, slug);

/** The run's served source name, or a neutral fallback once the source is gone. */
export const importSourceName = (
	t: Translate,
	run: Pick<ImportRunSummary, "source" | "pluginInstallationId">,
	names: ReadonlyMap<string, Text>,
) =>
	names.get(importRunSourceKey(run.pluginInstallationId, run.source)) ??
	t(kernelMessage("client.imports.unknown-source"));

const importRunFileNames = (inputSummary: Record<string, unknown>) => {
	const names = inputSummary["fileNames"];
	return Array.isArray(names)
		? names.filter((name): name is string => typeof name === "string")
		: [];
};

export const importRunProvenanceLabel = (
	t: Translate,
	formatters: Formatters,
	inputSummary: Record<string, unknown>,
) => {
	const names = importRunFileNames(inputSummary);
	return names.length === 0
		? undefined
		: t(kernelMessage("client.imports.provenance", { files: formatters.list().format(names) }));
};

export const liveImportRun = <Run extends Pick<ImportRunSummary, "status">>(runs: readonly Run[]) =>
	runs.find((run) => !isTerminalRunStatus(run.status));
