import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	paginationItems,
	useRyotInfiniteQuery,
	useRyotQuery,
} from "@ryot-io/plugin-client-sdk/react";
import { Button, Dialog, LoadMoreButton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { nextPageCursor } from "@ryot-io/ryotql/paging";
import { type RefObject, useState } from "react";

import {
	pluginSourceFileQuery,
	pluginSourceFilesQuery,
} from "#/modules/plugins/management/service";
import { useEdge } from "#/modules/shell/authenticated-shell-context";

const initialCursor: string | undefined = undefined;

const sourceLines = (text: string) => {
	const lines = text.split("\n");
	return lines.length > 1 && lines.at(-1) === "" ? lines.slice(0, -1) : lines;
};

/** A plugin's draft source, read-only: its files, then one file's text with line numbers. */
export function PluginSourceDialog(props: {
	readonly name: Text;
	readonly pluginId: string;
	readonly onClose: () => void;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const t = useT();
	const edge = useEdge();
	const [path, setPath] = useState<string>();
	return (
		<Dialog
			size="lg"
			onClose={props.onClose}
			triggerRef={props.triggerRef}
			placement={edge.compact ? "sheet" : "center"}
			closeLabel={t(kernelMessage("common.action.close"))}
			title={t(kernelMessage("client.plugins.source.title", { name: props.name }))}
		>
			{path === undefined ? (
				<PluginSourceFiles onOpen={setPath} pluginId={props.pluginId} />
			) : (
				<PluginSourceFile path={path} pluginId={props.pluginId} onBack={() => setPath(undefined)} />
			)}
		</Dialog>
	);
}

export function PluginSourceFiles(props: {
	readonly pluginId: string;
	readonly onOpen: (path: string) => void;
}) {
	const t = useT();
	const files = useRyotInfiniteQuery(
		pluginSourceFilesQuery,
		{ pluginId: props.pluginId },
		{
			initialPageParam: initialCursor,
			getNextPageParam: nextPageCursor,
			getPageInput: (input, after: string | undefined) => ({ ...input, after }),
		},
	);
	if (files.pages.length === 0) {
		return <SourceStatus failed={files.isError} />;
	}
	const items = paginationItems(
		files.pages,
		(page) => page.items,
		(file) => file.path,
	);
	return (
		<div className="flex flex-col gap-3">
			<ul className="flex flex-col" aria-label={t(kernelMessage("client.plugins.source.files"))}>
				{items.map((file) => (
					<li key={file.path} className="border-b border-border last:border-b-0">
						<button
							type="button"
							onClick={() => props.onOpen(file.path)}
							className="flex min-h-11 w-full items-center gap-3 py-2 text-left hover:bg-hover"
						>
							<span className="min-w-0 flex-1 break-all font-mono text-label text-text">
								{file.path}
							</span>
							<AppIcon name="chevron-right" className="shrink-0 text-text-subtle" />
						</button>
					</li>
				))}
			</ul>
			{files.hasNextPage ? (
				<LoadMoreButton
					onClick={files.loadMore}
					disabled={files.isFetchingNextPage}
					isFetchingNextPage={files.isFetchingNextPage}
				/>
			) : null}
		</div>
	);
}

export function PluginSourceFile(props: {
	readonly path: string;
	readonly pluginId: string;
	readonly onBack: () => void;
}) {
	const t = useT();
	const file = useRyotQuery(pluginSourceFileQuery, { path: props.path, pluginId: props.pluginId });
	const content = (() => {
		if (file.status !== "success") {
			return <SourceStatus failed={file.isError} />;
		}
		if (file.data === undefined) {
			return <SourceStatus failed />;
		}
		if (file.data.text === null) {
			return (
				<p className="text-body text-text-muted">
					{t(kernelMessage("client.plugins.source.binary"))}
				</p>
			);
		}
		const lines = sourceLines(file.data.text);
		return (
			<div className="flex overflow-x-auto rounded-md bg-surface-2 font-mono text-micro leading-5">
				<pre aria-hidden="true" className="select-none py-3 pr-3 pl-3 text-right text-text-subtle">
					{lines.map((_, index) => index + 1).join("\n")}
				</pre>
				<pre className="flex-1 py-3 pr-3 text-text">
					<code>{lines.join("\n")}</code>
				</pre>
			</div>
		);
	})();
	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center gap-2">
				<Button
					size="sm"
					variant="ghost"
					onClick={props.onBack}
					aria-label={t(kernelMessage("client.plugins.source.all-files"))}
				>
					<AppIcon name="chevron-left" />
				</Button>
				<h3 className="min-w-0 flex-1 break-all font-mono text-label text-text">{props.path}</h3>
			</div>
			{content}
		</div>
	);
}

function SourceStatus(props: { readonly failed: boolean }) {
	const t = useT();
	return (
		<StatusMessage className="text-body" tone={props.failed ? "error" : "pending"}>
			{t(
				props.failed
					? kernelMessage("client.plugins.source.load-failed")
					: kernelMessage("client.plugins.source.loading"),
			)}
		</StatusMessage>
	);
}
