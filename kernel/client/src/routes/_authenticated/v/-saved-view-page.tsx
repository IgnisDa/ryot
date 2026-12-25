import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, buttonClassName } from "@ryot-io/plugin-ui-sdk";
import { Link, useRouter } from "@tanstack/react-router";

import { usePageTitle } from "#/modules/navigation/page-title";
import { mainContentProps } from "#/modules/navigation/skip-link";
import { ClientPagePending } from "#/modules/pages/loading";
import { validateSavedViewSearch } from "#/modules/pages/preparation/saved-view";

export const savedViewRouteOptions = {
	gcTime: 0,
	shouldReload: false,
	errorComponent: SavedViewError,
	staticData: { clientPage: true },
	pendingComponent: ClientPagePending,
	notFoundComponent: SavedViewNotFound,
	validateSearch: validateSavedViewSearch,
};

function SavedViewError() {
	const t = useT();
	const router = useRouter();
	return (
		<SavedViewNotice
			title={kernelMessage("renderer.entity-browser.load-failed")}
			action={
				<Button onClick={() => void router.invalidate()}>
					{t(kernelMessage("common.action.try-again"))}
				</Button>
			}
		/>
	);
}

function SavedViewNotFound() {
	const t = useT();
	return (
		<SavedViewNotice
			title={kernelMessage("client.route.saved-view.not-found-title")}
			message={kernelMessage("client.route.saved-view.not-found-detail")}
			action={
				<Link to="/home" className={buttonClassName("primary", "md")}>
					{t(kernelMessage("client.route.page-not-found.home"))}
				</Link>
			}
		/>
	);
}

function SavedViewNotice(props: {
	readonly title: Message;
	readonly message?: Message;
	readonly action?: React.ReactNode;
}) {
	const t = useT();
	usePageTitle(t(props.title));
	return (
		<main
			{...mainContentProps}
			className="grid h-full min-h-96 place-content-center px-4 text-center"
		>
			<section
				aria-labelledby="saved-view-notice-title"
				className="grid w-full max-w-120 justify-items-center gap-2"
			>
				<div>
					<h1 id="saved-view-notice-title" className="text-heading font-semibold">
						{t(props.title)}
					</h1>
					{props.message === undefined ? null : (
						<p role="status" className="mt-1 text-body text-text-muted">
							{t(props.message)}
						</p>
					)}
				</div>
				{props.action}
			</section>
		</main>
	);
}
