import { afterEach, describe, expect, it } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";

import { decodePodcastOverview, decodePodcastSummary } from "../../tests/client/podcast/fixtures";
import { readyQueryResult } from "../../tests/client/query-result-fixture";
import { mountRyotClient } from "../../tests/client/test-support";
import { podcastSchema } from "../entries/podcast/screen";
import { mapMediaOverview } from "../media/overview-state";

const noopAdapter = {
	query: () => Effect.succeed({}),
	watchEntities: () => ({ update: () => undefined, dispose: () => undefined }),
};

const renderOverview = () =>
	mountRyotClient(
		noopAdapter,
		<podcastSchema.ScreenBody
			compact
			safeAreaTop={0}
			settled={undefined}
			refresh={() => undefined}
			refreshOverview={() => undefined}
			panels={{ episodes: null, activity: null }}
			state={{ status: "ready", summary: decodePodcastSummary() }}
			overview={mapMediaOverview(readyQueryResult(decodePodcastOverview()))}
		/>,
	);

afterEach(() => {
	document.body.innerHTML = "";
});

describe("podcast schema", () => {
	it("heads the summary with progress over aired episodes and the upcoming count", () => {
		const { unmount, container } = mountRyotClient(
			noopAdapter,
			<podcastSchema.ScreenBody
				compact
				safeAreaTop={0}
				settled={undefined}
				refresh={() => undefined}
				refreshOverview={() => undefined}
				panels={{ episodes: null, activity: null }}
				overview={mapMediaOverview(readyQueryResult(decodePodcastOverview()))}
				state={{ status: "ready", summary: decodePodcastSummary({ upcomingEpisodes: 3 }) }}
			/>,
		);

		expect(container.textContent).toContain("183 of 400 complete, 3 upcoming");
		unmount();
	});

	it("routes the providers' unlinked creators into the people and company rails", () => {
		const { unmount, container } = renderOverview();

		expect(container.textContent).toContain("PJ Vogt");
		expect(container.textContent).toContain("Gimlet Media");
		unmount();
	});
});
