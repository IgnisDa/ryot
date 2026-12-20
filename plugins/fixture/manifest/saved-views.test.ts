import { expect, it } from "bun:test";

import { objectContaining } from "@ryot-io/testing/matchers";

import { fixtureSavedViews } from "./saved-views";

it("does not project secret text into the all-field controls saved view", () => {
	const view = fixtureSavedViews[2];
	expect(view.dataSources.queries.savedView.output.fields).not.toContainEqual(
		objectContaining({ key: "secretText" }),
	);
});
