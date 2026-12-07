import { usePluginScreenSurface, useRyotViewport } from "@ryot-app/plugin-client-sdk/plugin";
import { createRyotQuery, useRyotQuery } from "@ryot-app/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-app/plugin-client-sdk/screen";
import { Skeleton, StatusMessage } from "@ryot-app/plugin-ui-sdk";
import type { RefObject } from "react";

import {
	type LibraryListProcessing,
	libraryMediaCountRecipe,
} from "../../../shared/lifecycle-list-recipes";
import { PLUGIN_PACKAGE_ID } from "../../../shared/plugin-identity";
import { ActivitySection } from "../../home/activity-section";
import { AddTitleMenu } from "../../home/add-title";
import { BacklogRail } from "../../home/backlog-rail";
import { ContinueRail, libraryStateQuery } from "../../home/continue-rail";
import { FirstRun } from "../../home/first-run";
import { LazySection } from "../../home/lazy-section";
import { SuggestionsRail } from "../../home/suggestions-rail";
import { TrendingRail } from "../../home/trending-rail";
import { UpcomingSection } from "../../home/upcoming-rail";
import { useLocalToday } from "../../home/use-local-today";
import { useMediaMessageBuilder, useMediaMessages } from "../../messages";

const libraryCountQuery = createRyotQuery(({ client }) =>
	client.data.query(libraryMediaCountRecipe(client.pluginIdentity(PLUGIN_PACKAGE_ID)), {}),
);

const CONTINUE = { state: "in_progress" } as const;

const BACKLOG = { state: "backlog" } as const;

const SKELETON_RAILS = 3;

export default function Home() {
	const { compact } = useRyotViewport();
	const { scrollRootRef } = usePluginScreenSurface();
	const message = useMediaMessageBuilder();
	return (
		<PluginScreenFrame
			title={message("plugin.name")}
			actions={<AddTitleMenu variant="button" />}
			barActions={<AddTitleMenu variant="icon" />}
		>
			<HomeBody compact={compact} scrollRootRef={scrollRootRef} />
		</PluginScreenFrame>
	);
}

export function HomeBody(props: {
	readonly compact: boolean;
	readonly scrollRootRef: RefObject<null | HTMLElement>;
}) {
	const { compact, scrollRootRef } = props;
	const today = useLocalToday();
	const gate = useRyotQuery(libraryCountQuery);
	const continuing = useRyotQuery(libraryStateQuery, CONTINUE);
	const backlog = useRyotQuery(libraryStateQuery, BACKLOG);
	if (gate.data === undefined && gate.status !== "error") {
		return <HomeSkeleton />;
	}
	if (gate.data === 0) {
		return <FirstRun compact={compact} />;
	}
	const processing = continuing.data?.processing ?? backlog.data?.processing;
	return (
		<div className={compact ? "flex flex-col gap-6" : "flex flex-col gap-8"}>
			{processing === undefined ? null : <LibraryProcessingNotice processing={processing} />}
			<ContinueRail today={today} compact={compact} result={continuing} />
			<UpcomingSection today={today} compact={compact} />
			<BacklogRail result={backlog} compact={compact} />
			<LazySection scrollRootRef={scrollRootRef}>
				<SuggestionsRail compact={compact} />
			</LazySection>
			<LazySection scrollRootRef={scrollRootRef}>
				<TrendingRail compact={compact} />
			</LazySection>
			<LazySection scrollRootRef={scrollRootRef}>
				<ActivitySection compact={compact} />
			</LazySection>
		</div>
	);
}

function HomeSkeleton() {
	const text = useMediaMessages();
	return (
		<div role="status" className="flex flex-col gap-8" aria-label={text("home.loading")}>
			{Array.from({ length: SKELETON_RAILS }, (_rail, index) => (
				<div key={index} className="flex flex-col gap-3">
					<Skeleton className="h-5 w-40" />
					<div className="flex gap-4 overflow-hidden">
						{Array.from({ length: 6 }, (_tile, tile) => (
							<Skeleton key={tile} className="h-48 w-32 shrink-0 rounded-lg" />
						))}
					</div>
				</div>
			))}
		</div>
	);
}

/** Why the library rails may be missing titles: they have not finished processing, or failed to. */
function LibraryProcessingNotice(props: { readonly processing: LibraryListProcessing }) {
	const text = useMediaMessages();
	const { state, titles, rebuilding } = props.processing;
	if (state === "failed") {
		return <StatusMessage tone="error">{text("home.library-processing.failed")}</StatusMessage>;
	}
	if (rebuilding) {
		return (
			<StatusMessage tone="pending">{text("home.library-processing.rebuilding")}</StatusMessage>
		);
	}
	return titles > 0 ? (
		<StatusMessage tone="pending">
			{text("home.library-processing.pending", { count: titles })}
		</StatusMessage>
	) : null;
}
