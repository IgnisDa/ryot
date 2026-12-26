import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	paginationItems,
	useNow,
	useRyotInfiniteQuery,
	useRyotMutation,
	useRyotQuery,
} from "@ryot-io/plugin-client-sdk/react";
import {
	DestructiveConfirmation,
	EmptyState,
	MenuButton,
	type MenuItem,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { submitForm } from "@ryot-io/plugin-ui-sdk/form";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { type SchemaFormValues, useSchemaForm } from "@ryot-io/plugin-ui-sdk/schema-form";
import { nextPageCursor } from "@ryot-io/ryotql/paging";
import { createFileRoute, notFound, useRouter } from "@tanstack/react-router";
import { Cause, Effect, Option } from "effect";
import { useRef, useState } from "react";

import { useTrackUsage } from "#/modules/analytics/usage";
import { AuthService } from "#/modules/auth/service";
import { demoProtectionMessage } from "#/modules/demo-protection";
import { IntegrationDetailView } from "#/modules/integrations/integration-detail-view";
import { useOAuthConnect } from "#/modules/integrations/oauth-connect";
import { storedIntegrationFormValues, updateIntegrationBody } from "#/modules/integrations/payload";
import {
	integrationDeleteConfirmation,
	integrationTitle,
} from "#/modules/integrations/presentation";
import {
	findOwnedIntegrationProvider,
	integrationLotLabel,
	integrationProviderNames,
} from "#/modules/integrations/provider-selection";
import { integrationSaveFailure } from "#/modules/integrations/save-failure";
import type { IntegrationClientDetail } from "#/modules/integrations/service";
import {
	deleteIntegrationMutation,
	getIntegration,
	integrationDetailQuery,
	integrationProvidersQuery,
	integrationRunsQuery,
	updateIntegrationMutation,
} from "#/modules/integrations/service";
import { useStepBack } from "#/modules/navigation/step-back";
import { useIngestionCatalogRefresh } from "#/modules/plugins/catalog/provider";
import { SettingsFrame } from "#/modules/settings/settings-frame";
import { RELATIVE_TIME_REFRESH_MS } from "#/modules/ui/date-time";
import { LoadErrorState } from "#/modules/ui/load-error-state";
import { isTerminalRunStatus } from "#/modules/ui/run/run-status";
import { RUN_LIST_POLL_MS, useRunPolling } from "#/modules/ui/run/use-run-polling";
import { useSchemaFileUpload } from "#/modules/ui/schema-form-upload";
import { UnsavedChanges } from "#/modules/ui/unsaved-changes";
import { useFormSeed } from "#/modules/ui/use-form-seed";
import { useLatestDefined } from "#/modules/ui/use-latest-defined";

export const Route = createFileRoute("/_authenticated/settings/integrations/$integrationId")({
	component: IntegrationDetailRoute,
	errorComponent: IntegrationLoadError,
	pendingComponent: IntegrationPending,
	notFoundComponent: IntegrationNotFound,
	loader: ({ params, context, abortController }) =>
		context.runtime.runPromise(
			Effect.gen(function* () {
				const trimmed = params.integrationId.trim();
				if (trimmed.length === 0) {
					throw notFound();
				}
				const auth = yield* AuthService;
				const session = auth.session(context.server).getSnapshot();
				if (session.status === "authenticated" && session.accessClass === "demo") {
					return { access: "demo" as const };
				}
				const outcome = yield* getIntegration(context.ryot, context.server, trimmed);
				if (Option.isNone(outcome)) {
					throw notFound();
				}
				return { integration: outcome.value, access: "standard" as const };
			}),
			{ signal: abortController.signal },
		),
});

function IntegrationDetailRoute() {
	const loaded = Route.useLoaderData();
	if (loaded.access === "demo") {
		return <DemoIntegrationDetail />;
	}
	return <StandardIntegrationDetail integration={loaded.integration} />;
}

function DemoIntegrationDetail() {
	const t = useT();
	return (
		<SettingsFrame
			backFallbackHref="/settings/integrations"
			title={t(kernelMessage("client.route.settings.integration.title"))}
		>
			<EmptyState
				description={t(demoProtectionMessage)}
				title={t(kernelMessage("client.route.settings.integration.demo-unavailable"))}
			/>
		</SettingsFrame>
	);
}

function IntegrationPending() {
	const t = useT();
	return (
		<SettingsFrame
			backFallbackHref="/settings/integrations"
			title={t(kernelMessage("client.route.settings.integration.title"))}
		>
			<StatusMessage tone="pending" className="py-16 text-center text-body">
				{t(kernelMessage("client.route.settings.integration.loading"))}
			</StatusMessage>
		</SettingsFrame>
	);
}

function IntegrationLoadError() {
	const t = useT();
	const router = useRouter();
	return (
		<SettingsFrame
			backFallbackHref="/settings/integrations"
			title={t(kernelMessage("client.route.settings.integration.title"))}
		>
			<LoadErrorState
				onRetry={() => void router.load()}
				title={t(kernelMessage("client.route.settings.integration.load-failed-title"))}
				detail={t(kernelMessage("client.route.settings.integration.load-failed-detail"))}
			/>
		</SettingsFrame>
	);
}

function IntegrationNotFound() {
	const t = useT();
	return (
		<SettingsFrame
			backFallbackHref="/settings/integrations"
			title={t(kernelMessage("client.route.settings.integration.title"))}
		>
			<EmptyState
				icon={<AppIcon size="2xl" name="search-x" className="text-text-muted" />}
				title={t(kernelMessage("client.route.settings.integration.not-found-title"))}
				description={t(kernelMessage("client.route.settings.integration.not-found-detail"))}
			/>
		</SettingsFrame>
	);
}

function StandardIntegrationDetail(props: { readonly integration: IntegrationClientDetail }) {
	const stepBack = useStepBack();
	const navigate = Route.useNavigate();
	const uploadFile = useSchemaFileUpload();
	const menuTrigger = useRef<HTMLButtonElement>(null);
	const [isConfirming, setIsConfirming] = useState(false);
	const [deleteFailed, setDeleteFailed] = useState(false);
	const detail = useRyotQuery(integrationDetailQuery, props.integration.id);
	const t = useT();
	const providers = useRyotQuery(integrationProvidersQuery);
	useIngestionCatalogRefresh(providers.refetch);
	const integration = detail.data ?? props.integration;
	const runs = useRyotInfiniteQuery(integrationRunsQuery, integration.id, {
		initialPageParam: undefined,
		getNextPageParam: nextPageCursor,
		getPageInput: (integrationId, after: string | undefined) => ({ after, integrationId }),
	});
	const runItems = paginationItems(
		runs.pages,
		(page) => page.items,
		(run) => run.id,
	);
	const trackUsage = useTrackUsage();
	const update = useRyotMutation(updateIntegrationMutation);
	const remove = useRyotMutation(deleteIntegrationMutation);
	const providerNames = integrationProviderNames(providers.data ?? [], t);
	const title = formatDisplayText(t, integrationTitle(integration, providerNames));
	const [saveDetail, setSaveDetail] = useState<Message | undefined>();
	const provider = useLatestDefined(
		findOwnedIntegrationProvider(providers.data ?? [], integration),
	);
	const oauth = useOAuthConnect({
		integrationId: integration.id,
		integrationProvider: {
			slug: integration.provider,
			owner: definitionOwner(integration.pluginId),
		},
	});

	const save = (values: SchemaFormValues) => {
		return Effect.runPromise(
			Effect.gen(function* () {
				if (provider === undefined) {
					return;
				}
				setSaveDetail(undefined);
				yield* update
					.mutateEffect({
						id: integration.id,
						payload: updateIntegrationBody({ values, provider, integration }),
					})
					.pipe(
						Effect.tap(() =>
							Effect.sync(() =>
								trackUsage({ action: "integration-update", service: integration.provider }),
							),
						),
						Effect.catchCause((cause) =>
							Effect.sync(() => setSaveDetail(integrationSaveFailure(Cause.squash(cause)).detail)),
						),
						Effect.asVoid,
					);
			}),
		);
	};

	const form = useSchemaForm({
		mode: "edit",
		onSubmit: (values) => void save(values),
		schemas: [provider?.commonSchema, provider?.settingsSchema],
	});

	useFormSeed(form, JSON.stringify([integration.id, integration.updatedAt, provider?.slug]), () =>
		provider === undefined ? {} : storedIntegrationFormValues({ provider, integration }),
	);
	const nowMs = useNow(RELATIVE_TIME_REFRESH_MS);

	const isPolling = runItems.some((run) => !isTerminalRunStatus(run.status));
	useRunPolling({ enabled: isPolling, refresh: runs.refetch, intervalMs: RUN_LIST_POLL_MS });

	const confirmDelete = () => {
		setDeleteFailed(false);
		return Effect.runPromise(
			remove.mutateEffect(integration.id).pipe(
				Effect.tap(() =>
					Effect.sync(() => {
						setIsConfirming(false);
						stepBack(
							() =>
								void navigate({
									replace: true,
									to: "/settings/integrations",
									search: { create: undefined },
								}),
						);
					}),
				),
				Effect.catchCause(() => Effect.sync(() => setDeleteFailed(true))),
				Effect.asVoid,
			),
		);
	};

	const menuItems: readonly MenuItem[] = [
		{
			key: "delete",
			destructive: true,
			label: t(kernelMessage("client.route.settings.integration.delete-action")),
			onSelect: () => {
				setDeleteFailed(false);
				setIsConfirming(true);
			},
		},
	];

	return (
		<SettingsFrame
			title={title}
			backFallbackHref="/settings/integrations"
			actions={
				<MenuButton
					trigger="bar"
					items={menuItems}
					triggerRef={menuTrigger}
					label={t(kernelMessage("client.route.settings.integration.actions"))}
				/>
			}
			meta={
				<p className="text-label text-text-muted">
					{t(
						kernelMessage("client.route.settings.integration.meta", {
							lot: integrationLotLabel(integration.lot),
							state: integration.isDisabled ? "paused" : "active",
						}),
					)}
				</p>
			}
		>
			<IntegrationDetailView
				form={form}
				nowMs={nowMs}
				runs={runItems}
				provider={provider}
				uploadFile={uploadFile}
				integration={integration}
				saving={update.isPending}
				connectOAuth={oauth.connect}
				hasMoreRuns={runs.hasNextPage}
				onShowOlderRuns={runs.loadMore}
				onSave={() => submitForm(form)}
				isFetchingRuns={runs.isFetching}
				oauthDisabledReason={oauth.disabledReason}
				isFetchingNextRuns={runs.isFetchingNextPage}
				saveDetail={saveDetail === undefined ? undefined : t(saveDetail)}
				onResume={() => {
					form.setFieldValue("fields", (fields) => ({ ...fields, isDisabled: false }));
					submitForm(form);
				}}
			/>
			<form.Subscribe selector={(state) => state.isDirty}>
				{(isDirty) => <UnsavedChanges dirty={isDirty && !isConfirming} />}
			</form.Subscribe>
			{isConfirming && (
				<DestructiveConfirmation
					triggerRef={menuTrigger}
					pending={remove.isPending}
					onConfirm={() => void confirmDelete()}
					pendingLabel={t(kernelMessage("common.status.deleting"))}
					detail={t(integrationDeleteConfirmation(integration, providerNames))}
					title={t(kernelMessage("client.route.settings.integration.delete-title"))}
					actionLabel={t(kernelMessage("client.route.settings.integration.delete-action"))}
					onClose={() => {
						setDeleteFailed(false);
						setIsConfirming(false);
					}}
					errorMessage={
						deleteFailed
							? t(kernelMessage("client.route.settings.integration.delete-failed"))
							: undefined
					}
				/>
			)}
		</SettingsFrame>
	);
}
