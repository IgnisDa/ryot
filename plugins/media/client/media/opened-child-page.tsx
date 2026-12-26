import {
	type EntityRendererProps,
	usePluginLocation,
	useRyotViewport,
} from "@ryot-io/plugin-client-sdk/plugin";
import {
	ManagedAssetProvider,
	type RyotQuery,
	useRyotQuery,
} from "@ryot-io/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import { EmptyState } from "@ryot-io/plugin-ui-sdk";
import { type ReactNode, useRef, useState } from "react";

import type { MediaActivityProfile } from "../../shared/media-activity-profiles";
import { useMediaMessages } from "../messages";
import { useActivityLogSubmission } from "./activity-log/queries";
import { MediaEpisodeOverlays } from "./episode-overlays";
import type { MediaEpisodeRender } from "./episodes";
import { type MediaEpisode, mediaEpisodesManagedAssets } from "./episodes-state";
import { OpenedContainerContext } from "./opened-container";
import { MediaLoadError } from "./primitives";
import { classifyRyotQueryResult } from "./query-state";
import { MediaSummarySkeleton } from "./summary-header";
import type { MediaSummaryArtwork } from "./summary-state";

type OpenedChild = {
	readonly containerId: string;
	readonly parentId: EntityRendererProps["entityId"];
};

type OpenedChildParent = {
	readonly artwork: MediaSummaryArtwork;
	readonly Screen: (props: EntityRendererProps) => ReactNode;
	readonly entitySchemaSlug: EntityRendererProps["entitySchemaSlug"];
};

/** A page about something inside a title: the title itself, already showing where that thing is. */
export const openedChildPage = <Child extends OpenedChild>(input: {
	readonly parent: OpenedChildParent;
	readonly overlay?: (child: Child) => ReactNode;
	readonly query: RyotQuery<{ readonly entityId: string }, null | Child>;
}) => {
	const { parent, overlay } = input;

	function OpenedChildScreen(props: { readonly entityId: string }) {
		const text = useMediaMessages();
		const { compact } = useRyotViewport();
		const result = useRyotQuery(input.query, { entityId: props.entityId });
		const state = classifyRyotQueryResult(result);
		if (state.status === "ready" && state.value !== null) {
			const child = state.value;
			return (
				<OpenedContainerContext value={child.containerId}>
					<parent.Screen entityId={child.parentId} entitySchemaSlug={parent.entitySchemaSlug} />
					{overlay?.(child)}
				</OpenedContainerContext>
			);
		}
		let body = (
			<MediaSummarySkeleton
				compact={compact}
				artwork={parent.artwork}
				title={text("summary.loading-title")}
			/>
		);
		if (state.status === "ready") {
			body = (
				<EmptyState
					title={text("summary.unavailable-title")}
					description={text("summary.unavailable-missing")}
				/>
			);
		} else if (state.status !== "loading") {
			body = <MediaLoadError onRetry={result.refetch} message={text("summary.error-load-title")} />;
		}
		return (
			<PluginScreenFrame hideTitle title={null}>
				{body}
			</PluginScreenFrame>
		);
	}

	return () => {
		const location = usePluginLocation();
		return location.kind === "entity" ? (
			<OpenedChildScreen key={location.entityId} entityId={location.entityId} />
		) : null;
	};
};

function OpenedEpisode<
	Episode extends OpenedChild & MediaEpisode & { readonly isCustom: boolean },
>(props: {
	readonly episode: Episode;
	readonly logger: MediaActivityProfile;
	readonly render: MediaEpisodeRender<Episode>;
}) {
	const { episode } = props;
	const [open, setOpen] = useState(true);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const logSubmission = useActivityLogSubmission();
	const { compact, safeAreaTop } = useRyotViewport();
	if (!open) {
		return null;
	}
	return (
		<ManagedAssetProvider assets={mediaEpisodesManagedAssets([episode])}>
			<MediaEpisodeOverlays
				compact={compact}
				episode={episode}
				render={props.render}
				triggerRef={triggerRef}
				safeAreaTop={safeAreaTop}
				editable={episode.isCustom}
				logSubmission={logSubmission}
				onClose={() => setOpen(false)}
				log={{ logger: props.logger, parentEntityId: episode.parentId }}
			/>
		</ManagedAssetProvider>
	);
}

/** An episode's page: its show or podcast at that episode, with the episode's sheet open. */
export const openedEpisodePage = <
	Episode extends OpenedChild & MediaEpisode & { readonly isCustom: boolean },
>(input: {
	readonly parent: OpenedChildParent;
	readonly logger: MediaActivityProfile;
	readonly render: MediaEpisodeRender<Episode>;
	readonly query: RyotQuery<{ readonly entityId: string }, null | Episode>;
}) =>
	openedChildPage({
		query: input.query,
		parent: input.parent,
		overlay: (episode) => (
			<OpenedEpisode episode={episode} render={input.render} logger={input.logger} />
		),
	});
