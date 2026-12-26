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
import { StatusMessage } from "@ryot-io/plugin-ui-sdk";
import type { IntegrationList } from "@ryot-io/ryotql-recipes/integrations";
import { nextPageCursor } from "@ryot-io/ryotql/paging";
import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";
import { useRef, useState } from "react";

import { AuthService } from "#/modules/auth/service";
import { useIsDemoSession } from "#/modules/demo-protection";
import {
	IntegrationCreateWizard,
	type IntegrationProviderPickerState,
} from "#/modules/integrations/create-wizard";
import {
	type IntegrationListState,
	type IntegrationPauseState,
	IntegrationsView,
} from "#/modules/integrations/integrations-view";
import { integrationProviderNames } from "#/modules/integrations/provider-selection";
import {
	integrationProvidersQuery,
	integrationsQuery,
	syncIntegrationsMutation,
} from "#/modules/integrations/service";
import { useIngestionCatalogRefresh } from "#/modules/plugins/catalog/provider";
import {
	preferencesQuery,
	updatePreferencesMutation,
} from "#/modules/settings/preferences-service";
import { SettingsFrame } from "#/modules/settings/settings-frame";
import { RELATIVE_TIME_REFRESH_MS } from "#/modules/ui/date-time";
import { useSearchParamModal } from "#/modules/ui/search-param-modal";

const queryListState = (result: {
	readonly isPending: boolean;
	readonly hasNextPage: boolean;
	readonly pages: readonly IntegrationList[];
}): undefined | IntegrationListState => {
	if (result.pages.length === 0) {
		return result.isPending ? undefined : { status: "failed" };
	}
	const integrations = paginationItems(
		result.pages,
		(page) => page.items,
		(integration) => integration.id,
	);
	return integrations.length === 0
		? { status: "empty" }
		: { integrations, status: "ready", hasMore: result.hasNextPage };
};

export const Route = createFileRoute("/_authenticated/settings/integrations/")({
	component: IntegrationsRoute,
	validateSearch: (search) => ({
		create: search.create === true || search.create === "true" ? true : undefined,
	}),
});

function IntegrationsRoute() {
	const { server, runtime } = Route.useRouteContext();
	const isDemo = useIsDemoSession(runtime.runSync(AuthService).session(server));
	const navigate = Route.useNavigate();
	const { create } = Route.useSearch();
	const [syncSucceeded, setSyncSucceeded] = useState(false);
	const [syncDetail, setSyncDetail] = useState<Message | undefined>();
	const listed = useRyotInfiniteQuery(integrationsQuery, undefined, {
		initialPageParam: undefined,
		getNextPageParam: nextPageCursor,
		getPageInput: (_input, after: string | undefined) => after,
	});
	const t = useT();
	const providerQuery = useRyotQuery(integrationProvidersQuery);
	useIngestionCatalogRefresh(providerQuery.refetch);
	const sync = useRyotMutation(syncIntegrationsMutation);
	const preferences = useRyotQuery(preferencesQuery);
	const updatePreferences = useRyotMutation(updatePreferencesMutation);
	const [requestedPause, setRequestedPause] = useState<boolean | undefined>();
	const state = queryListState(listed);
	const nowMs = useNow(RELATIVE_TIME_REFRESH_MS);

	let providers: IntegrationProviderPickerState = { status: "loading" };
	if (providerQuery.data !== undefined) {
		providers =
			providerQuery.data.length === 0
				? { status: "empty" }
				: { status: "ready", sources: providerQuery.data };
	} else if (providerQuery.isError) {
		providers = { status: "failed" };
	}

	const syncAll = () => {
		setSyncDetail(undefined);
		setSyncSucceeded(false);
		return Effect.runPromise(
			sync.mutateEffect().pipe(
				Effect.tap(() =>
					Effect.sync(() => {
						setSyncSucceeded(true);
						setSyncDetail(kernelMessage("client.route.settings.integrations.sync-started"));
					}),
				),
				Effect.catchCause(() =>
					Effect.sync(() =>
						setSyncDetail(kernelMessage("client.route.settings.integrations.sync-failed")),
					),
				),
			),
		);
	};

	const storedPause = preferences.data?.disableIntegrations;
	const pause: undefined | IntegrationPauseState =
		storedPause === undefined
			? undefined
			: {
					error: updatePreferences.error,
					paused: requestedPause ?? storedPause,
					isSaving: updatePreferences.isPending,
				};

	const changePause = (paused: boolean) => {
		setRequestedPause(paused);
		return Effect.runPromise(
			updatePreferences
				.mutateEffect({ disableIntegrations: paused })
				.pipe(Effect.catchCause(() => Effect.sync(() => setRequestedPause(undefined)))),
		);
	};

	// Setting up often goes on in the other app, with the address the new integration's page shows.
	const created = useRef<string>(undefined);
	const wizard = useSearchParamModal({
		isOpen: create === true,
		open: () => void navigate({ search: { create: true } }),
		close: () => void navigate({ replace: true, search: { create: undefined } }),
		onCompleted: () => {
			if (created.current !== undefined) {
				void navigate({
					params: { integrationId: created.current },
					to: "/settings/integrations/$integrationId",
				});
			}
		},
	});

	return (
		<SettingsFrame
			backFallbackHref="/settings"
			title={t(kernelMessage("client.settings.section.integrations"))}
		>
			{state === undefined ? (
				<StatusMessage tone="pending" className="py-16 text-center text-body">
					{t(kernelMessage("client.route.settings.integrations.loading"))}
				</StatusMessage>
			) : (
				<IntegrationsView
					state={state}
					nowMs={nowMs}
					pause={pause}
					readOnly={isDemo}
					onConnect={wizard.open}
					onRetry={listed.refetch}
					isSyncing={sync.isPending}
					onShowMore={listed.loadMore}
					syncSucceeded={syncSucceeded}
					isFetching={listed.isFetching}
					onSyncAll={() => void syncAll()}
					isFetchingNextPage={listed.isFetchingNextPage}
					onPauseChange={(paused) => void changePause(paused)}
					syncDetail={syncDetail === undefined ? undefined : t(syncDetail)}
					providerNames={integrationProviderNames(
						providers.status === "ready" ? providers.sources : [],
						t,
					)}
				/>
			)}
			{create === true && !isDemo && (
				<IntegrationCreateWizard
					providers={providers}
					onClose={wizard.close}
					onRetryProviders={providerQuery.refetch}
					onCreated={(id) => {
						created.current = id;
						wizard.markCompleted();
					}}
				/>
			)}
		</SettingsFrame>
	);
}
