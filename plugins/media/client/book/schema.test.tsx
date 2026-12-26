import { afterEach, describe, expect, it } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";

import { decodeFlatActivity } from "../../tests/client/flat-media/activity-fixture";
import { readyQueryResult } from "../../tests/client/query-result-fixture";
import { mountRyotClient } from "../../tests/client/test-support";
import { bookSchema } from "../entries/book/screen";

const noopAdapter = { query: () => Effect.succeed({}) };

afterEach(() => {
	document.body.innerHTML = "";
});

describe("book schema", () => {
	it("totals pages read and marks the total as a floor when a read book has no page count", () => {
		const { unmount, container } = mountRyotClient(
			noopAdapter,
			<bookSchema.Activity
				compact
				entityId="media-1"
				refresh={() => undefined}
				state={bookSchema.mapActivity(
					readyQueryResult(
						decodeFlatActivity({ completionCount: 2, consumedAmount: 640, unknownAmountCount: 1 }),
					),
				)}
			/>,
		);
		expect(container.querySelector('[aria-label="Reading record"]')).not.toBeNull();
		expect(container.textContent).toContain("Reads");
		expect(container.textContent).toContain("Pages");
		expect(container.textContent).toContain("640+");
		expect(container.textContent).not.toContain("Time");
		expect(container.textContent).toContain("Finished the book");
		unmount();
	});
});
