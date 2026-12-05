import type { PageDraftBuildIdentity } from "@ryot-app/contract/modules/pages/identity";
import type { PreparedClientPage } from "@ryot-app/contract/modules/pages/schemas";
import { useT } from "@ryot-app/i18n/react";
import type { Text } from "@ryot-app/i18n/text";
import { kernelMessage } from "@ryot-app/kernel-messages/message";
import { createRyotHostQuery, useRyotQuery } from "@ryot-app/plugin-client-sdk/react";
import { StatusMessage } from "@ryot-app/plugin-ui-sdk";
import { createUuid } from "@ryot-app/ts-utils/uuid";
import { useRouteContext, useRouterState } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";

import type { AuthenticatedApiError } from "#/api/authenticated";
import { PagesApi } from "#/api/pages";
import { KernelHostServices } from "#/host-services";
import { historyEntry } from "#/modules/navigation/history-entry";
import { PageDocumentHost } from "#/modules/pages/runtime/page-document-host";
import {
	createClientPagePresentationController,
	useEdge,
	useShellChrome,
} from "#/modules/shell/authenticated-shell-context";

const pagePreviewQuery = createRyotHostQuery<
	PageDraftBuildIdentity,
	PreparedClientPage,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, hostServices }) =>
		hostServices.runtime
			.runSync(PagesApi)
			.prepare(hostServices.scope, { payload: { target: { kind: "page-preview", ...input } } }),
	{ cancelOnUnmount: true, hostServices: KernelHostServices },
);

export function EmbeddedPagePreview(props: {
	readonly title: Text;
	readonly identity: PageDraftBuildIdentity;
}) {
	const t = useT();
	const preview = useRyotQuery(pagePreviewQuery, props.identity);
	const { scope, theme, runtime, backInterceptors } = useRouteContext({ from: "/_authenticated" });
	const chrome = useShellChrome();
	const edge = useEdge();
	const location = useRouterState({ select: (state) => state.location });
	const triggerRef = useRef<null | HTMLElement>(null);
	const presentation = useMemo(() => createClientPagePresentationController(() => undefined), []);
	const entry = historyEntry(location.state);
	const [owner] = useState(createUuid);
	const [generation, setGeneration] = useState(0);
	const retry = () => {
		preview.refetch();
		setGeneration((value) => value + 1);
	};
	if (preview.isError) {
		return (
			<StatusMessage
				tone="error"
				action={{ onClick: retry, label: t(kernelMessage("common.action.retry")) }}
			>
				{t(kernelMessage("client.pages.preview.unavailable"))}
			</StatusMessage>
		);
	}
	const prepared = preview.data;
	if (prepared === undefined || preview.isFetching) {
		return (
			<StatusMessage tone="pending" className="text-sm">
				{t(kernelMessage("client.pages.preview.loading"))}
			</StatusMessage>
		);
	}
	const { identity } = props;
	return (
		<PageDocumentHost
			active
			embedded
			scope={scope}
			theme={theme}
			owner={owner}
			runtime={runtime}
			edgeLeading={null}
			onReloadCurrent={retry}
			freshnessCheckRevision={0}
			presentation={presentation}
			backInterceptors={backInterceptors}
			document={{ prepared, title: props.title }}
			operationTargets={prepared.identity.operationTargets}
			chrome={{ ...chrome, triggerRef, safeAreaTop: 0, safeAreaBottom: 0 }}
			key={`${identity.pageId}:${identity.draftRevision}:${identity.definitionHash}:${identity.artifactHash}:${generation}`}
			navigation={{
				...entry,
				leading: "none",
				edgeBack: false,
				compact: edge.compact,
				location: { search: "", kind: "route", path: location.pathname },
			}}
		/>
	);
}
