import { afterEach, expect } from "bun:test";

import type {
	PublishedContent,
	PublishedSection,
} from "@ryot-io/contract/modules/publishing/schemas";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { testI18nWrapper } from "#/modules/i18n/provider.test-support";

import { PageContent } from "./page";
import type { PageActions } from "./sections";

afterEach(cleanup);

const section = (rest: Partial<PublishedSection>): PublishedSection => ({
	items: [],
	next: null,
	columns: [],
	kind: "list",
	id: "section",
	...rest,
});
const item = (key: string, name = key, rest = {}) => ({
	key,
	name,
	values: {},
	image: null,
	...rest,
});

const mount = (sections: readonly PublishedSection[], actions?: PageActions) => {
	const content: PublishedContent = {
		sections,
		cover: null,
		byline: "Maya",
		title: "My page",
		accent: "default",
	};
	render(<PageContent compact={false} content={content} {...(actions ? { actions } : {})} />, {
		wrapper: testI18nWrapper(),
	});
};

it.live("searches the whole list, not only the part that has loaded", () =>
	Effect.gen(function* () {
		const asked: string[] = [];
		const opened: string[] = [];
		mount([section({ next: "b", items: [item("a", "Piranesi"), item("b", "The Hobbit")] })], {
			open: (_section, { name }) => opened.push(name),
			more: (id, after) => {
				asked.push(after);
				return Effect.succeed(
					after === "b"
						? { next: "c", section: id, items: [item("c", "Circe")] }
						: { next: null, section: id, items: [item("d", "Dune")] },
				);
			},
		});
		fireEvent.change(screen.getByRole("searchbox"), { target: { value: "dune" } });
		const found = yield* Effect.promise(() => screen.findByRole("button", { name: /Dune/ }));
		expect(asked).toEqual(["b", "c"]);
		expect(within(screen.getByRole("list")).getAllByRole("button")).toHaveLength(1);
		fireEvent.click(found);
		expect(opened).toEqual(["Dune"]);
	}),
);
