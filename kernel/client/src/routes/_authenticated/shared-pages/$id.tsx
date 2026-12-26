import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Skeleton } from "@ryot-io/plugin-ui-sdk";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

import { blankPage, NEW_PAGE } from "#/modules/publishing/draft";
import { type EditorSearch, PageEditor } from "#/modules/publishing/editor";
import { pageQuery, pagesQuery, sharingMessage } from "#/modules/publishing/service";
import { AppScreen } from "#/modules/shell/app-screen";
import { LoadErrorState } from "#/modules/ui/load-error-state";
import { useSearchParamModal } from "#/modules/ui/search-param-modal";

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

export const Route = createFileRoute("/_authenticated/shared-pages/$id")({
	component: EditorRoute,
	validateSearch: (search: Record<string, unknown>): EditorSearch => ({
		section: text(search["section"]),
		replace: text(search["replace"]),
		add: typeof search["add"] === "number" ? search["add"] : undefined,
		view: search["view"] === "access" || search["view"] === "visitor" ? search["view"] : undefined,
	}),
});

const usePanels = (search: EditorSearch) => {
	const navigate = Route.useNavigate();
	const panel = useSearchParamModal<[EditorSearch]>({
		onCompleted: () => undefined,
		open: (next) => void navigate({ search: next }),
		close: () => void navigate({ search: {}, replace: true }),
		isOpen: [search.add, search.view, search.section, search.replace].some(
			(value) => value !== undefined,
		),
	});
	return {
		...search,
		open: panel.open,
		close: panel.close,
		swap: (next: EditorSearch) => void navigate({ search: next, replace: true }),
	};
};

function NewPage(props: {
	readonly id: string | undefined;
	readonly onCreated: (page: string) => void;
	readonly panels: ReturnType<typeof usePanels>;
}) {
	const pages = useRyotQuery(pagesQuery);
	return pages.data ? (
		<PageEditor
			panels={props.panels}
			pages={pages.data.pages}
			origin={pages.data.origin}
			onCreated={props.onCreated}
			page={{ revision: 0, id: undefined, draft: blankPage }}
			summary={pages.data.pages.find(({ page }) => page === props.id)}
		/>
	) : (
		<PageFallback error={pages.error} onRetry={pages.refetch} />
	);
}

function EditorRoute() {
	const { id } = Route.useParams();
	const navigate = Route.useNavigate();
	const panels = usePanels(Route.useSearch());
	/** The page this screen created, which stays on screen as it was when it gets its address. */
	const [created, setCreated] = useState<string>();
	return id === NEW_PAGE || id === created ? (
		<NewPage
			id={created}
			panels={panels}
			onCreated={(page) => {
				setCreated(page);
				void navigate({ replace: true, params: { id: page }, search: (search) => search });
			}}
		/>
	) : (
		<ExistingPage id={id} key={id} panels={panels} />
	);
}

function PageFallback(props: {
	readonly error: unknown;
	readonly missing?: boolean;
	readonly onRetry: () => void;
}) {
	const t = useT();
	return (
		<AppScreen
			backFallbackHref="/shared-pages"
			title={t(kernelMessage("client.shared-pages.title"))}
		>
			{props.error || props.missing ? (
				<LoadErrorState
					onRetry={props.onRetry}
					title={t(kernelMessage("client.shared-pages.page.load-failed"))}
					detail={t(
						props.error
							? sharingMessage(props.error, kernelMessage("client.shared-pages.load-failed-detail"))
							: kernelMessage("error.publishing.unavailable"),
					)}
				/>
			) : (
				<Skeleton className="h-64 rounded-lg" />
			)}
		</AppScreen>
	);
}

function ExistingPage(props: {
	readonly id: string;
	readonly panels: ReturnType<typeof usePanels>;
}) {
	const { id } = props;
	const page = useRyotQuery(pageQuery, id, { refreshOnMutation: false });
	const pages = useRyotQuery(pagesQuery);
	const summary = pages.data?.pages.find((candidate) => candidate.page === id);
	if (page.data && pages.data && summary) {
		return (
			<PageEditor
				summary={summary}
				panels={props.panels}
				pages={pages.data.pages}
				origin={pages.data.origin}
				page={{ id, draft: page.data.draft, revision: page.data.revision }}
			/>
		);
	}
	return (
		<PageFallback
			error={page.error ?? pages.error}
			onRetry={() => {
				page.refetch();
				pages.refetch();
			}}
			missing={pages.data !== undefined && !pages.isFetching && summary === undefined}
		/>
	);
}
