import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { PageShortcutKey } from "@ryot-io/plugin-client-contract";
import { Button, StatusMessage, useShortcut } from "@ryot-io/plugin-ui-sdk";
import { useLayoutEffect, useRef } from "react";

import { HomeSectionsSkeleton } from "#/modules/home/sections-skeleton";

export function PageShortcut(props: {
	readonly onPress: () => void;
	readonly shortcut: PageShortcutKey;
}) {
	const press = useRef(props.onPress);
	useLayoutEffect(() => {
		press.current = props.onPress;
	});
	useShortcut(props.shortcut, () => press.current());
	return null;
}

export function EmbeddedFrameUpdate(props: {
	readonly inline: boolean;
	readonly onReload: () => void;
}) {
	const t = useT();
	return (
		<StatusMessage
			tone="pending"
			action={{ onClick: props.onReload, label: t(kernelMessage("common.action.reload")) }}
		>
			{t(
				kernelMessage(
					props.inline ? "client.pages.host.update-detail" : "client.pages.host.preview-changed",
				),
			)}
		</StatusMessage>
	);
}

export function SaveFailure(props: { readonly onRetry: () => void }) {
	const t = useT();
	return (
		<div className="absolute top-0 right-0 left-0 z-10 flex items-center justify-between gap-2 bg-surface px-4 py-2 text-body">
			<StatusMessage tone="error">
				{t(kernelMessage("client.pages.host.save-failed"))}
			</StatusMessage>
			<Button type="button" variant="secondary" onClick={props.onRetry}>
				{t(kernelMessage("common.action.try-again"))}
			</Button>
		</div>
	);
}

export function EmbeddedFrameFailure(props: {
	readonly inline: boolean;
	readonly onRetry: () => void;
}) {
	const t = useT();
	return props.inline ? (
		<StatusMessage
			tone="error"
			action={{ onClick: props.onRetry, label: t(kernelMessage("common.action.try-again")) }}
		>
			{t(kernelMessage("client.pages.host.inline-failed"))}
		</StatusMessage>
	) : (
		<div role="alert">
			<p>{t(kernelMessage("client.pages.host.preview-failed"))}</p>
			<Button onClick={props.onRetry}>{t(kernelMessage("common.action.try-again"))}</Button>
		</div>
	);
}

export function EmbeddedFrameLoading(props: {
	readonly inline: boolean;
	readonly onRetry: undefined | (() => void);
}) {
	const t = useT();
	if (props.onRetry) {
		return (
			<StatusMessage
				tone="pending"
				action={{ onClick: props.onRetry, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.pages.loading.slow"))}
			</StatusMessage>
		);
	}
	return props.inline ? (
		<div role="status">
			<span className="sr-only">{t(kernelMessage("client.pages.host.inline-loading"))}</span>
			<HomeSectionsSkeleton />
		</div>
	) : (
		<StatusMessage tone="pending">{t(kernelMessage("client.pages.preview.loading"))}</StatusMessage>
	);
}
