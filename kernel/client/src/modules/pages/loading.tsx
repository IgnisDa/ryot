import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, ScreenFrame, Spinner } from "@ryot-io/plugin-ui-sdk";
import { type ReactNode, useContext, useRef } from "react";

import { usePageTitle } from "#/modules/navigation/page-title";
import { mainContentProps } from "#/modules/navigation/skip-link";
import { VisibleClientPageContext } from "#/modules/pages/documents/route-document";
import { useScreenLeadingControl } from "#/modules/shell/app-screen";
import { useEdge, useShellChrome } from "#/modules/shell/authenticated-shell-context";

export function ClientPagePending() {
	return useContext(VisibleClientPageContext) ? null : <ClientPageLoadingScreen />;
}

export function ClientPageLoading(props: {
	readonly title: Text;
	readonly compact: boolean;
	readonly leading: ReactNode;
	readonly safeAreaTop: number;
	/** Set once the wait has gone on long enough to explain. */
	readonly onRetry?: undefined | (() => void);
}) {
	const t = useT();
	const scrollRootRef = useRef<HTMLDivElement>(null);
	return (
		<div ref={scrollRootRef} className="ui-scroll-end flex h-full flex-col overflow-y-auto bg-bg">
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
				<div className="grid justify-items-center gap-4 text-center">
					<section
						role="status"
						aria-atomic="true"
						className="grid animate-appear-late justify-items-center gap-3 text-text-muted"
					>
						<Spinner />
						<h1 className="sr-only">{props.title}</h1>
						{props.onRetry ? (
							<p className="animate-appear text-body">
								{t(kernelMessage("client.pages.loading.slow"))}
							</p>
						) : null}
					</section>
					{props.onRetry ? (
						<Button type="button" variant="secondary" onClick={props.onRetry}>
							{t(kernelMessage("common.action.try-again"))}
						</Button>
					) : null}
				</div>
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
