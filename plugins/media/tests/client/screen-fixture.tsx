import type { EntitySettleReason } from "@ryot-app/plugin-client-sdk";
import { Effect } from "@ryot-app/plugin-client-sdk/effect";
import type { ReactNode } from "react";

import type { MediaOverviewState } from "../../client/media/overview-state";
import { mapMediaOverview } from "../../client/media/overview-state";
import type { MediaSummaryState } from "../../client/media/summary-state";
import { readyQueryResult } from "./query-result-fixture";
import { mountRyotClient } from "./test-support";

const noopAdapter = {
	query: () => Effect.succeed({}),
	watchEntities: () => ({ update: () => undefined, dispose: () => undefined }),
};

type MediaScreenBody<Summary, Overview> = (props: {
	readonly compact: boolean;
	readonly safeAreaTop: number;
	readonly refresh: () => void;
	readonly refreshOverview: () => void;
	readonly state: MediaSummaryState<Summary>;
	readonly overview: MediaOverviewState<Overview>;
	readonly settled: undefined | EntitySettleReason;
	readonly panels: { readonly activity: ReactNode };
}) => ReactNode;

export const renderMediaScreenBody = <Summary, Overview>(
	schema: { readonly ScreenBody: MediaScreenBody<Summary, Overview> },
	summary: Summary,
	overview: Overview,
) =>
	mountRyotClient(
		noopAdapter,
		<schema.ScreenBody
			compact
			safeAreaTop={0}
			settled={undefined}
			refresh={() => undefined}
			panels={{ activity: null }}
			refreshOverview={() => undefined}
			state={{ summary, status: "ready" }}
			overview={mapMediaOverview(readyQueryResult(overview))}
		/>,
	);
