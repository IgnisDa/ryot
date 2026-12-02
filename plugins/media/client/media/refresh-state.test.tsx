import { describe, expect, it } from "bun:test";

import { RyotClientError } from "@ryot-app/plugin-client-sdk";
import { Effect } from "@ryot-app/plugin-client-sdk/effect";
import { assert } from "@ryot-app/testing/assert";
import { fireEvent, getAllByRole } from "@testing-library/dom";

import {
	errorQueryResult,
	pendingQueryResult,
	readyQueryResult,
} from "../../tests/client/query-result-fixture";
import { decodeShowActivity } from "../../tests/client/show/activity-fixture";
import { decodeShowSeasonsResult } from "../../tests/client/show/episodes-fixture";
import { decodeShowOverview } from "../../tests/client/show/overview-fixture";
import { decodeShowSummaryResult, showSummaryRow } from "../../tests/client/show/summary-fixture";
import { mountRyotClient } from "../../tests/client/test-support";
import { mapShowSeasons } from "../show/episodes-state";
import { showSchema } from "../show/schema";
import { mapMediaOverview } from "./overview-state";
import { MediaRefreshStatus } from "./primitives";
import { classifyRyotQueryResult } from "./query-state";

describe("show refresh failures", () => {
	it.each(["transport", "malformed-result"] as const)(
		"retains all decoded content after %s failure",
		(reason) => {
			const error = new RyotClientError({ reason: reason });
			const summary = errorQueryResult(
				error,
				decodeShowSummaryResult({ show: [showSummaryRow], requested: [{ schemaSlug: "show" }] }),
			);
			const overview = errorQueryResult(error, decodeShowOverview());
			const seasons = errorQueryResult(error, decodeShowSeasonsResult({}));
			const activity = errorQueryResult(error, decodeShowActivity());
			expect(mapShowSeasons(seasons).status).toBe("ready");
			expect(showSchema.mapActivity(activity).status).toBe("ready");
			let retries = 0;
			const retry = () => {
				retries += 1;
			};
			const view = mountRyotClient(
				{
					query: () => Effect.succeed({}),
					watchEntities: () => ({ update: () => undefined, dispose: () => undefined }),
				},
				<showSchema.ScreenBody
					compact
					safeAreaTop={0}
					refresh={retry}
					settled={undefined}
					refreshOverview={retry}
					overview={mapMediaOverview(overview)}
					state={showSchema.mapSummary(summary)}
					panels={{ episodes: null, activity: null }}
					summaryRefreshStatus={<MediaRefreshStatus result={{ ...summary, refetch: retry }} />}
					overviewRefreshStatus={<MediaRefreshStatus result={{ ...overview, refetch: retry }} />}
				/>,
			);
			expect(view.container.textContent).toContain("Adolescence");
			expect(view.container.textContent).toContain("Owen Cooper");
			expect(view.container.querySelectorAll('[role="status"]')).toHaveLength(2);
			const [tryAgain] = getAllByRole(view.container, "button", { name: "Try again" });
			assert(tryAgain instanceof HTMLElement);
			fireEvent.click(tryAgain);
			expect(retries).toBe(1);
			view.unmount();
		},
	);

	it("keeps null data authoritative and reserves initial errors for missing data", () => {
		const error = new RyotClientError({ reason: "transport" });
		expect(mapShowSeasons(errorQueryResult(error, null)).status).toBe("empty");
		expect(classifyRyotQueryResult(errorQueryResult(error))).toEqual({ status: "transport-error" });
		expect(
			classifyRyotQueryResult(
				errorQueryResult(new RyotClientError({ reason: "malformed-result" })),
			),
		).toEqual({ status: "malformed" });
		const view = mountRyotClient(
			{ query: () => Effect.succeed({}) },
			<>
				<MediaRefreshStatus result={errorQueryResult(error)} />
				<MediaRefreshStatus result={pendingQueryResult()} />
				<MediaRefreshStatus result={readyQueryResult(null)} />
			</>,
		);
		expect(view.container.textContent).toBe("");
		view.unmount();
	});
});
