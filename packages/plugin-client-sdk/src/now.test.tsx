import { afterEach, describe, expect } from "bun:test";

import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

import { useLocalToday, useNow } from "./now";
import { RyotProvider } from "./queries/provider";
import { createTestRyotClock, TestI18nProvider } from "./testing";

const roots: Root[] = [];
const clocks: Array<ReturnType<typeof createTestRyotClock>> = [];

afterEach(() => {
	act(() => roots.splice(0).forEach((root) => root.unmount()));
	document.body.replaceChildren();
	return Effect.runPromise(
		Effect.forEach(clocks.splice(0), (clock) => Effect.promise(() => clock.dispose()), {
			discard: true,
		}),
	);
});

const mount = Effect.fnUntraced(function* (start: string, element: ReactNode) {
	const clock = createTestRyotClock();
	clocks.push(clock);
	yield* Effect.promise(() => clock.setTime(Date.parse(start)));
	const container = document.createElement("output");
	document.body.append(container);
	const root = createRoot(container);
	roots.push(root);
	act(() =>
		root.render(
			<TestI18nProvider>
				<RyotProvider runtime={clock.runtime}>{element}</RyotProvider>
			</TestI18nProvider>,
		),
	);
	return {
		read: () => container.textContent,
		advance: (millis: number) => Effect.promise(() => clock.advance(millis)),
	};
});

function Today() {
	return useLocalToday();
}

function Now(props: { readonly running: boolean }) {
	return new Date(useNow(1000, props.running)).toISOString();
}

describe("useNow", () => {
	it.live("reads the schedule again every interval while running", () =>
		Effect.gen(function* () {
			const view = yield* mount("2026-09-25T10:00:00.000Z", <Now running />);
			expect(view.read()).toBe("2026-09-25T10:00:00.000Z");

			yield* view.advance(999);
			expect(view.read()).toBe("2026-09-25T10:00:00.000Z");

			yield* view.advance(1);
			expect(view.read()).toBe("2026-09-25T10:00:01.000Z");
		}),
	);

	it.live("holds its reading while stopped", () =>
		Effect.gen(function* () {
			const view = yield* mount("2026-09-25T10:00:00.000Z", <Now running={false} />);

			yield* view.advance(5000);
			expect(view.read()).toBe("2026-09-25T10:00:00.000Z");
		}),
	);
});

describe("useLocalToday", () => {
	it.live("turns to the next day at midnight", () =>
		Effect.gen(function* () {
			const view = yield* mount("2026-09-25T23:59:00.000Z", <Today />);
			expect(view.read()).toBe("2026-09-25");

			yield* view.advance(59_999);
			expect(view.read()).toBe("2026-09-25");

			yield* view.advance(1);
			expect(view.read()).toBe("2026-09-26");
		}),
	);
});
