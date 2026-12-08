import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { ScreenFrame, Spinner } from "@ryot-io/plugin-ui-sdk";
import { type ReactNode, useRef } from "react";

import { usePageTitle } from "#/modules/navigation/page-title";
import { mainContentProps } from "#/modules/navigation/skip-link";
import { useHasPublishedClientPageDocument } from "#/modules/pages/documents/state";
import { useScreenLeadingControl } from "#/modules/shell/app-screen";
import { useEdge, useShellChrome } from "#/modules/shell/authenticated-shell-context";

export function ClientPagePending() {
	return useHasPublishedClientPageDocument() ? null : <ClientPageLoadingScreen />;
}

export function ClientPageLoading(props: {
	readonly title: Text;
	readonly compact: boolean;
	readonly leading: ReactNode;
	readonly safeAreaTop: number;
}) {
	const scrollRootRef = useRef<HTMLDivElement>(null);
	return (
		<div
			ref={scrollRootRef}
			className="flex h-full flex-col overflow-y-auto bg-bg pb-[max(32px,env(safe-area-inset-bottom))]"
		>
			<ScreenFrame
				hideTitle
				title={props.title}
				compact={props.compact}
				leading={props.leading}
				scrollRootRef={scrollRootRef}
				safeAreaTop={props.safeAreaTop}
			>
				{null}
			</ScreenFrame>
			<div className="grid min-h-64 flex-1 place-items-center px-6">
				<section
					role="status"
					aria-atomic="true"
					className="flex max-w-full items-center gap-2.5 text-text-muted"
				>
					<Spinner />
					<h1 className="max-w-full text-body font-medium wrap-break-word text-text">
						{props.title}
					</h1>
				</section>
			</div>
		</div>
	);
}

function ClientPageLoadingScreen() {
	const { compact } = useEdge();
	const { safeAreaTop } = useShellChrome();
	const t = useT();
	const leading = useScreenLeadingControl();
	const title = t(kernelMessage("client.pages.loading.title"));
	usePageTitle(title);
	return (
		<main {...mainContentProps} className="h-full">
			<ClientPageLoading
				title={title}
				compact={compact}
				leading={leading}
				safeAreaTop={safeAreaTop}
			/>
		</main>
	);
}
