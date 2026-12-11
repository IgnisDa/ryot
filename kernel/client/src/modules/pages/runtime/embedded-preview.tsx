import type { PageDraftBuildIdentity } from "@ryot-io/contract/modules/pages/identity";
import type {
	PagePreviewTarget,
	PluginDraftClientPageTarget,
	PreparedClientPage,
} from "@ryot-io/contract/modules/pages/schemas";
import type { PluginDraftIdentity } from "@ryot-io/contract/modules/plugins/workspaces";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createRyotHostQuery, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { createUuid } from "@ryot-io/ts-utils/uuid";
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

type PreviewTarget = typeof PagePreviewTarget.Type | typeof PluginDraftClientPageTarget.Type;

const previewQuery = createRyotHostQuery<
	PreviewTarget,
	PreparedClientPage,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, hostServices }) =>
		hostServices.runtime
			.runSync(PagesApi)
			.prepare(hostServices.scope, { payload: { target: input } }),
	{ cancelOnUnmount: true, hostServices: KernelHostServices },
);

export function EmbeddedPagePreview(props: {
	readonly title: Text;
	readonly identity: PageDraftBuildIdentity;
}) {
	return (
		<EmbeddedPreview title={props.title} target={{ ...props.identity, kind: "page-preview" }} />
	);
}

/** A built plugin draft from its root route. */
export function EmbeddedPluginDraftPreview(props: {
	readonly title: Text;
	readonly identity: PluginDraftIdentity;
}) {
	return (
		<EmbeddedPreview
			title={props.title}
			target={{ ...props.identity, path: "/", kind: "plugin-draft" }}
		/>
	);
}

function EmbeddedPreview(props: { readonly title: Text; readonly target: PreviewTarget }) {
	const t = useT();
	const preview = useRyotQuery(previewQuery, props.target);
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
				action={{ onClick: retry, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.pages.preview.unavailable"))}
			</StatusMessage>
		);
	}
	const prepared = preview.data;
	if (prepared === undefined || preview.isFetching) {
		return (
			<StatusMessage tone="pending" className="text-body">
				{t(kernelMessage("client.pages.preview.loading"))}
			</StatusMessage>
		);
	}
	const { target } = props;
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
			key={`${Object.values(target).join(":")}:${generation}`}
			chrome={{ ...chrome, triggerRef, safeAreaTop: 0, safeAreaBottom: 0 }}
			navigation={{
				...entry,
				leading: "none",
				edgeBack: false,
				compact: edge.compact,
				location: {
					search: "",
					kind: "route",
					path: target.kind === "plugin-draft" ? target.path : location.pathname,
				},
			}}
		/>
	);
}
