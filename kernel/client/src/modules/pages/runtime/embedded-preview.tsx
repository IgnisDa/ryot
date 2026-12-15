import type {
	PluginDraftClientPageTarget,
	PreparedClientPage,
} from "@ryot-io/contract/modules/pages/schemas";
import type {
	PluginCaptureLayout,
	PluginDraftIdentity,
} from "@ryot-io/contract/modules/plugins/drafts";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createRyotHostQuery, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { SegmentedControl, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { useRouteContext, useRouterState } from "@tanstack/react-router";
import clsx from "clsx";
import { useMemo, useRef, useState } from "react";

import type { AuthenticatedApiError } from "#/api/authenticated";
import { PagesApi } from "#/api/pages";
import { KernelHostServices } from "#/host-services";
import { useEntitlement } from "#/modules/entitlements/context";
import { historyEntry } from "#/modules/navigation/history-entry";
import type { PreviewCapture } from "#/modules/pages/capture/service";
import { PreviewCaptureAction, type PreviewCaptureSend } from "#/modules/pages/capture/sheet";
import { PageDocumentHost } from "#/modules/pages/runtime/page-document-host";
import {
	createClientPagePresentationController,
	useEdge,
	useShellChrome,
} from "#/modules/shell/authenticated-shell-context";

type PreviewTarget = typeof PluginDraftClientPageTarget.Type;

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

/** A built plugin draft from its root route. */
export function EmbeddedPluginDraftPreview(props: {
	readonly title: Text;
	readonly send: PreviewCaptureSend;
	readonly identity: PluginDraftIdentity;
}) {
	return (
		<EmbeddedPreview
			send={props.send}
			title={props.title}
			target={{ ...props.identity, path: "/", kind: "plugin-draft" }}
		/>
	);
}

function EmbeddedPreview(props: {
	readonly title: Text;
	readonly target: PreviewTarget;
	readonly send: PreviewCaptureSend;
}) {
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
	const pro = useEntitlement("pro");
	const [selectedLayout, setSelectedLayout] = useState<PluginCaptureLayout>("full");
	const [capture, setCapture] = useState<PreviewCapture>();
	const layout = edge.compact ? "phone" : selectedLayout;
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
		<div className="flex h-full flex-col">
			{edge.compact && !pro ? null : (
				<div className="flex items-center justify-between gap-2 border-b border-border p-2">
					{edge.compact ? null : (
						<SegmentedControl
							value={layout}
							onChange={setSelectedLayout}
							label={t(kernelMessage("client.pages.preview.layout"))}
							options={[
								{
									value: "phone",
									label: t(kernelMessage("client.pages.preview.layout-phone")),
									content: t(kernelMessage("client.pages.preview.layout-phone")),
								},
								{
									value: "full",
									label: t(kernelMessage("client.pages.preview.layout-full")),
									content: t(kernelMessage("client.pages.preview.layout-full")),
								},
							]}
						/>
					)}
					{pro ? (
						<PreviewCaptureAction
							layout={layout}
							send={props.send}
							capture={capture}
							identity={{
								pluginId: target.pluginId,
								revisionId: target.revisionId,
								draftRevision: target.draftRevision,
							}}
						/>
					) : null}
				</div>
			)}
			<div className="flex min-h-0 flex-1 justify-center">
				<div
					className={clsx(
						"h-full w-full",
						layout === "phone" && !edge.compact && "max-w-sm border-x border-border",
					)}
				>
					<PageDocumentHost
						active
						scope={scope}
						theme={theme}
						owner={owner}
						runtime={runtime}
						embedded="preview"
						edgeLeading={null}
						onReloadCurrent={retry}
						freshnessCheckRevision={0}
						presentation={presentation}
						backInterceptors={backInterceptors}
						operationTargets={prepared.identity.operationTargets}
						key={`${Object.values(target).join(":")}:${layout}:${generation}`}
						chrome={{ ...chrome, triggerRef, safeAreaTop: 0, safeAreaBottom: 0 }}
						document={{
							prepared,
							title: props.title,
							onCaptureReady: (next) => setCapture(() => next),
						}}
						navigation={{
							...entry,
							leading: "none",
							edgeBack: false,
							compact: layout === "phone",
							location: { search: "", kind: "route", path: target.path },
						}}
					/>
				</div>
			</div>
		</div>
	);
}
