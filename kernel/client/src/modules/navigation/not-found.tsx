import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { buttonClassName, EmptyState } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";

import { usePageTitle } from "./page-title";
import { mainContentProps } from "./skip-link";

export function PageNotFound() {
	const t = useT();
	const title = t(kernelMessage("client.route.page-not-found.title"));
	usePageTitle(title);
	return (
		<main {...mainContentProps} className="grid min-h-dvh place-content-center px-6">
			<EmptyState
				title={title}
				icon={<AppIcon size="xl" name="search-x" />}
				description={t(kernelMessage("client.route.page-not-found.help"))}
				action={
					<a href="/home" className={buttonClassName("primary", "md")}>
						{t(kernelMessage("client.route.page-not-found.home"))}
					</a>
				}
			/>
		</main>
	);
}
