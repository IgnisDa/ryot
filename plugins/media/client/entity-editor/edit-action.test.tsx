import { expect } from "bun:test";

import { fireEvent, getByRole, queryByRole } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { act } from "react";

import {
	decodeFlatSummary,
	fixtureSummaryRecipe,
} from "../../tests/client/flat-media/summary-fixture";
import { clickRyotElement, mountRyotClient } from "../../tests/client/test-support";
import { MediaSummaryHeader } from "../media/summary-header";
import type { MediaEntitySummaryValue } from "../media/summary-state";

const header = (media: MediaEntitySummaryValue) => (
	<MediaSummaryHeader
		media={media}
		compact={false}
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

const editItem = (container: HTMLElement) => {
	clickRyotElement(getByRole(container, "button", { name: "More actions" }));
	const item = queryByRole(document.body, "menuitem", { name: "Edit" });
	act(() => {
		fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
	});
	return item;
};

it.each([
	{ offered: true, isCustom: true, schemaSlug: "movie" },
	{ offered: false, isCustom: false, schemaSlug: "movie" },
	{ offered: false, isCustom: true, schemaSlug: "media-library" },
])(
	"offers editing only for entries the person created: $schemaSlug, custom $isCustom",
	({ offered, isCustom, schemaSlug }) => {
		const mounted = mountRyotClient(
			{},
			header(decodeFlatSummary(fixtureSummaryRecipe, { isCustom, schemaSlug })),
		);
		try {
			expect(editItem(mounted.container) !== null).toBe(offered);
		} finally {
			mounted.unmount();
		}
	},
);
