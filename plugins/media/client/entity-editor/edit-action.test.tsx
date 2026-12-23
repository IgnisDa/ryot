import { expect } from "bun:test";

import { queryByRole } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";

import {
	decodeFlatSummary,
	fixtureSummaryRecipe,
} from "../../tests/client/flat-media/summary-fixture";
import { mountRyotClient } from "../../tests/client/test-support";
import { MediaSummaryHeader } from "../media/summary-header";
import type { MediaEntitySummaryValue } from "../media/summary-state";

const header = (media: MediaEntitySummaryValue) => (
	<MediaSummaryHeader
		media={media}
		compact={false}
		settled={undefined}
		artwork={{ aspect: "portrait" }}
		detail={{
			tags: [],
			facts: [],
			links: [],
			identityDetail: undefined,
			rail: { logActivity: undefined },
		}}
	/>
);

it("hides edit for provider-backed entities and unsupported custom schemas", () => {
	const mounted = mountRyotClient(
		{},
		header(decodeFlatSummary(fixtureSummaryRecipe, { isCustom: false, schemaSlug: "movie" })),
	);
	try {
		expect(queryByRole(mounted.container, "button", { name: "Edit" })).toBeNull();
		mounted.rerender(
			header(
				decodeFlatSummary(fixtureSummaryRecipe, { isCustom: true, schemaSlug: "media-library" }),
			),
		);
		expect(queryByRole(mounted.container, "button", { name: "Edit" })).toBeNull();
	} finally {
		mounted.unmount();
	}
});
