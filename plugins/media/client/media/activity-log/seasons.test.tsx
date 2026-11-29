import { afterEach, describe, expect } from "bun:test";

import type { Pagination } from "@ryot-app/contract/modules/ryotql/language";
import { Effect } from "@ryot-app/plugin-client-sdk/effect";
import { bindTestRequest } from "@ryot-app/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { fireEvent, getAllByRole, getByRole, queryByRole, waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { act } from "react";

import { rowsResult } from "../../../tests/client/query-result-fixture";
import {
	clickRyotElement,
	flushRyotClient,
	mountRyotClient,
} from "../../../tests/client/test-support";
import { rowsPagination } from "../../../tests/ryotql-test-utils";
import { ActivitySeasonSelector } from "../episode-picker";

afterEach(() => {
	document.body.innerHTML = "";
});

describe("activity season choices", () => {
	it.live(
		"pages beyond one hundred seasons and makes the final season selectable",
		() =>
			Effect.gen(function* () {
				const pages: Array<undefined | Pagination> = [];
				const selected: number[] = [];
				const view = mountRyotClient(
					{
						query: (request) => {
							const page = rowsPagination(bindTestRequest(request), "seasons");
							pages.push(page);
							const index = Number(page?.after?.replace("seasons-", "") ?? 0);
							return Effect.succeed({
								data: {
									seasons: rowsResult(
										Array.from({ length: Math.min(40, 125 - index * 40) }, (_, offset) => ({
											seasonNumber: index * 40 + offset + 1,
											id: `season-${index * 40 + offset + 1}`,
											name: `Season ${index * 40 + offset + 1}`,
										})),
										{
											limit: 40,
											hasMore: index < 3,
											nextCursor: index < 3 ? `seasons-${index + 1}` : null,
										},
									),
								},
							});
						},
					},
					<ActivitySeasonSelector
						seasonNumber={1}
						entityId="show-1"
						onSeason={(season) => selected.push(season.seasonNumber)}
					/>,
				);
				yield* Effect.promise(() => flushRyotClient());
				for (const count of [2, 3, 4]) {
					clickRyotElement(getByRole(view.container, "button", { name: "Load more seasons" }));
					yield* Effect.promise(() => flushRyotClient());
					yield* Effect.promise(() => waitFor(() => expect(pages).toHaveLength(count)));
				}
				expect(queryByRole(view.container, "button", { name: "Load more seasons" })).toBeNull();
				clickRyotElement(getByRole(view.container, "combobox", { name: /^Season:/ }));
				yield* Effect.promise(() => flushRyotClient());
				const picker = getByRole(document.body, "listbox", { name: "Season" });
				expect(getAllByRole(picker, "option")).toHaveLength(125);
				const option = getByRole(picker, "option", { name: "Season 125" });
				void act(() => fireEvent.pointerDown(option, { pointerType: "mouse" }));
				clickRyotElement(option);
				yield* Effect.promise(() => flushRyotClient());
				expect(selected).toEqual([125]);
				expect(pages.map((page) => page?.limit)).toEqual([40, 40, 40, 40]);
				view.unmount();
			}),
		testTimeout,
	);
});
