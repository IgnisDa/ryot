import { expect } from "bun:test";

import type { Entitlements } from "@ryot-io/contract/schema/entitlement";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { mountHostedTestScreen } from "#/host-screen.test-support";

import { collection, createTestPublishing, listDraft } from "./publishing.test-support";
import { ShareWindow } from "./share";

const mount = (
	publishing: ReturnType<typeof createTestPublishing>,
	entitlements: Entitlements = ["pro"],
) => {
	const customized: string[] = [];
	mountHostedTestScreen(
		<ShareWindow
			onClose={() => undefined}
			target={{ kind: "list", source: collection }}
			onCustomize={(page) => customized.push(page)}
		/>,
		{ entitlements, layer: publishing.layer, query: () => Effect.die("unused") },
	);
	return customized;
};
const button = (name: string) =>
	Effect.promise(() =>
		waitFor(() => {
			const found = screen.getByRole<HTMLButtonElement>("button", { name });
			expect(found.disabled).toBe(false);
			return found;
		}),
	);

it.live(
	"shows the page first, shares exactly what is ticked, and then the link",
	() =>
		Effect.gen(function* () {
			const publishing = createTestPublishing();
			mount(publishing);
			yield* button("Create link");
			expect(screen.queryByRole("checkbox", { name: "Empty" })).toBeNull();
			expect(
				screen.getByRole("checkbox", { name: "Your rating" }).getAttribute("aria-checked"),
			).toBe("false");
			expect(publishing.calls).toEqual([]);
			fireEvent.click(screen.getByRole("checkbox", { name: "Your rating" }));
			fireEvent.click(yield* button("Create link"));
			yield* Effect.promise(() => screen.findByDisplayValue(/\/s\/page-1#/));
			expect(publishing.calls).toEqual(["save Winter books", "publish Winter books"]);
			expect(publishing.pages.get("page-1")?.published?.sections[0]).toMatchObject({
				include: ["year", "rating"],
			});
		}),
	testTimeout,
);

it.live(
	"finds the page that already shares this list instead of making another",
	() =>
		Effect.gen(function* () {
			const publishing = createTestPublishing({ old: { draft: listDraft, published: listDraft } });
			const customized = mount(publishing);
			yield* Effect.promise(() => screen.findByDisplayValue(/\/s\/old#/));
			fireEvent.click(yield* button("Customize page"));
			expect(customized).toEqual(["old"]);
			expect(publishing.calls).toEqual([]);
		}),
	testTimeout,
);

it.live(
	"tells Community which page is already shared before making a second one",
	() =>
		Effect.gen(function* () {
			const other = { ...listDraft, sections: [], title: "Another page" };
			const publishing = createTestPublishing({ other: { draft: other, published: other } });
			mount(publishing, []);
			yield* button("Another page");
			expect(screen.queryByRole("button", { name: "Create link" })).toBeNull();
		}),
	testTimeout,
);
