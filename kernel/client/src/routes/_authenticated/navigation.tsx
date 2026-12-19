import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createFileRoute } from "@tanstack/react-router";

import { usePageTitle } from "#/modules/navigation/page-title";
import { mainContentProps } from "#/modules/navigation/skip-link";
import { useNavigationEditorController } from "#/modules/shell/authenticated-shell-context";
import { useIsDesktop } from "#/modules/shell/breakpoint";
import { NavigationEditorScreen } from "#/modules/shell/navigation-editor/editor-frames";
import { navigationEditorSection } from "#/modules/shell/navigation-editor/editor-panel";

export const Route = createFileRoute("/_authenticated/navigation")({
	component: NavigationEditorRoute,
	validateSearch: (search) => ({ section: navigationEditorSection(search) }),
});

// On desktop the editor takes over the sidebar, so this route's content only dims. Below `md` the
// editor is the page, and the shell drops its own header.
function NavigationEditorRoute() {
	const t = useT();
	usePageTitle(t(kernelMessage("client.shell.customize.title")));
	const isDesktop = useIsDesktop();
	const { section } = Route.useSearch();
	const { editor, onSave, onLeave, readOnly, onAddTracker } = useNavigationEditorController();

	return (
		<main {...mainContentProps} className="h-full min-h-0">
			{isDesktop ? (
				<div aria-hidden="true" className="h-full bg-overlay" />
			) : (
				<NavigationEditorScreen
					editor={editor}
					onSave={onSave}
					onLeave={onLeave}
					readOnly={readOnly}
					initialSection={section}
					onAddTracker={onAddTracker}
				/>
			)}
		</main>
	);
}
