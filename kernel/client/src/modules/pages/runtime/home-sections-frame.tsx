import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { useRouteContext, useRouterState } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";

import { defineKernelQuery, runHostGroup } from "#/host-services";
import { HomeSectionsSkeleton } from "#/modules/home/sections-skeleton";
import { historyEntry } from "#/modules/navigation/history-entry";
import { PageDocumentHost } from "#/modules/pages/runtime/page-document-host";
import { usePluginCatalog } from "#/modules/plugins/catalog/provider";
import {
	createClientPagePresentationController,
	useShellChrome,
} from "#/modules/shell/authenticated-shell-context";

const homeSectionsQuery = defineKernelQuery(
	({ hostServices }) =>
		runHostGroup(hostServices, "pages", (group) =>
			group.prepare({ payload: { target: { kind: "home" } } }),
		),
	{ cancelOnUnmount: true },
);

export function HomeSectionsFrame(props: { readonly compact: boolean }) {
	const t = useT();
	const prepared = useRyotQuery(homeSectionsQuery, undefined, { refreshOnMutation: false });
	const { scope, theme, runtime, backInterceptors } = useRouteContext({ from: "/_authenticated" });
	const chrome = useShellChrome();
	const { invalidationRevision } = usePluginCatalog();
	const location = useRouterState({ select: (state) => state.location });
	const triggerRef = useRef<null | HTMLElement>(null);
	const presentation = useMemo(() => createClientPagePresentationController(() => undefined), []);
	const [owner] = useState(createUuid);
	const [generation, setGeneration] = useState(0);
	const reload = () => {
		prepared.refetch();
		setGeneration((value) => value + 1);
	};
	if (prepared.data === undefined) {
		return prepared.isError ? (
			<StatusMessage
				tone="error"
				action={{ onClick: reload, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.pages.host.inline-failed"))}
			</StatusMessage>
		) : (
			<div role="status" aria-label={t(kernelMessage("client.pages.host.inline-loading"))}>
				<HomeSectionsSkeleton />
			</div>
		);
	}
	return (
		<PageDocumentHost
			active
			scope={scope}
			theme={theme}
			owner={owner}
			runtime={runtime}
			embedded="inline"
			edgeLeading={null}
			onReloadCurrent={reload}
			prepared={prepared.data}
			presentation={presentation}
			backInterceptors={backInterceptors}
			freshnessCheckRevision={invalidationRevision}
			title={t(kernelMessage("client.shell.home"))}
			key={`${prepared.data.composition.hash}:${generation}`}
			chrome={{ ...chrome, triggerRef, safeAreaTop: 0, safeAreaBottom: 0 }}
			navigation={{
				...historyEntry(location.state),
				leading: "none",
				edgeBack: false,
				compact: props.compact,
				location: { path: "/", search: "", kind: "route" },
			}}
		/>
	);
}
