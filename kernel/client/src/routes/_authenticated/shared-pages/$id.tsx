import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Skeleton } from "@ryot-io/plugin-ui-sdk";
import { createFileRoute } from "@tanstack/react-router";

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

function EditorRoute() {
	const t = useT();
	const { id } = Route.useParams();
	const search = Route.useSearch();
	const navigate = Route.useNavigate();
	const page = useRyotQuery(pageQuery, id, { refreshOnMutation: false });
	const pages = useRyotQuery(pagesQuery);
	const panel = useSearchParamModal<[EditorSearch]>({
		onCompleted: () => undefined,
		open: (next) => void navigate({ search: next }),
		close: () => void navigate({ search: {}, replace: true }),
		isOpen: [search.add, search.view, search.section, search.replace].some(
			(value) => value !== undefined,
		),
	});
	const summary = pages.data?.pages.find((candidate) => candidate.page === id);
	const error = page.error ?? pages.error;
	if (page.data && pages.data && summary) {
		return (
			<PageEditor
				key={id}
				page={page.data}
				summary={summary}
				pages={pages.data.pages}
				origin={pages.data.origin}
				panels={{
					...search,
					open: panel.open,
					close: panel.close,
					swap: (next) => void navigate({ search: next, replace: true }),
				}}
			/>
		);
	}
	const missing = pages.data !== undefined && !pages.isFetching && summary === undefined;
	return (
		<AppScreen
			backFallbackHref="/shared-pages"
			title={t(kernelMessage("client.shared-pages.title"))}
		>
			{error || missing ? (
				<LoadErrorState
					title={t(kernelMessage("client.shared-pages.page.load-failed"))}
					onRetry={() => {
						page.refetch();
						pages.refetch();
					}}
					detail={t(
						error
							? sharingMessage(error, kernelMessage("client.shared-pages.load-failed-detail"))
							: kernelMessage("error.publishing.unavailable"),
					)}
				/>
			) : (
				<Skeleton className="h-64 rounded-lg" />
			)}
		</AppScreen>
	);
}
