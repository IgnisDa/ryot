import { PluginDraftClientPageTarget } from "@ryot-io/contract/modules/pages/schemas";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createFileRoute } from "@tanstack/react-router";
import { Effect, Schema } from "effect";
import { useCallback, useState } from "react";

import { PagesApi } from "#/api/pages";
import { useShowAssistant } from "#/modules/assistant/panel";
import { useEntitlement } from "#/modules/entitlements/context";
import type { PreviewCapture } from "#/modules/pages/capture/service";
import { PreviewCaptureAction } from "#/modules/pages/capture/sheet";
import { useClientPageDocument } from "#/modules/pages/documents/state";
import { ClientPagePending } from "#/modules/pages/loading";
import { ClientPageNotice } from "#/modules/pages/notice";
import { useEdge, useShellChrome } from "#/modules/shell/authenticated-shell-context";

export const Route = createFileRoute("/_authenticated/plugin-preview/$pluginId")({
	gcTime: 0,
	component: PluginPreview,
	loaderDeps: ({ search }) => search,
	pendingComponent: ClientPagePending,
	errorComponent: () => (
		<ClientPageNotice title={kernelMessage("client.route.plugin-preview.unavailable")} />
	),
	validateSearch: (search) => ({
		draftRevision: Number(search.draftRevision),
		path: typeof search.path === "string" ? search.path : "/",
		revisionId: typeof search.revisionId === "string" ? search.revisionId : "",
	}),
	loader: ({ deps, params, context, abortController }) =>
		context.runtime.runPromise(
			Schema.decodeUnknownEffect(PluginDraftClientPageTarget)({
				...deps,
				kind: "plugin-draft",
				pluginId: params.pluginId,
			}).pipe(
				Effect.flatMap((target) =>
					context.runtime.runSync(PagesApi).prepare(context.scope, { payload: { target } }),
				),
			),
			{ signal: abortController.signal },
		),
});

function PluginPreview() {
	const t = useT();
	const edge = useEdge();
	const chrome = useShellChrome();
	const pro = useEntitlement("pro");
	const showAssistant = useShowAssistant();
	const prepared = Route.useLoaderData();
	const [frame, setFrame] = useState<{
		readonly capture: PreviewCapture;
		readonly prepared: typeof prepared;
	}>();
	// The shell keeps earlier previews' frames, which release their capture when they close.
	const onCaptureReady = useCallback(
		(capture: undefined | PreviewCapture) =>
			setFrame((current) => {
				if (capture !== undefined) {
					return { capture, prepared };
				}
				return current?.prepared === prepared ? undefined : current;
			}),
		[prepared],
	);
	useClientPageDocument({
		prepared,
		onCaptureReady,
		title: t(kernelMessage("client.assistant.plugin-draft.default-name")),
	});
	const { target } = prepared.context;
	if (!pro || target.kind !== "plugin-draft") {
		return null;
	}
	return (
		<div className="absolute right-4 z-10 mb-4" style={{ bottom: chrome.safeAreaBottom }}>
			<PreviewCaptureAction
				send={{ onSent: showAssistant }}
				layout={edge.compact ? "phone" : "full"}
				capture={frame?.prepared === prepared ? frame.capture : undefined}
				identity={{
					pluginId: target.pluginId,
					revisionId: target.revisionId,
					draftRevision: target.draftRevision,
				}}
			/>
		</div>
	);
}
