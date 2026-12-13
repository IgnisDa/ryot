import { describe, expect } from "bun:test";

import type { ApplicationDestination } from "@ryot-io/contract/modules/applications/schemas";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import axe from "axe-core";
import { Effect } from "effect";
import { useRef, useState } from "react";

import type { AuthSessionStore } from "#/modules/auth/service";
import { testI18nWrapper, testMessageCatalog } from "#/modules/i18n/provider.test-support";
import { MobileDrawer } from "#/modules/shell/mobile-drawer";

const wrapper = testI18nWrapper([testMessageCatalog("Fixture")]);

const snapshot = {
	status: "authenticated",
	accessClass: "standard",
	user: { image: null, id: "user-1", name: "Test User", email: "user@ryot.test" },
} as const;

const session: AuthSessionStore = { getSnapshot: () => snapshot, subscribe: () => () => undefined };

const journal: ApplicationDestination = {
	search: [],
	icon: "book",
	summary: false,
	name: "Journal",
	slug: "journal",
	packageId: null,
	kind: "overview",
	href: "/p/test/journal",
	key: "overview:journal",
	installationId: "installation-journal",
};

type HarnessProps = {
	readonly hasDrawer?: boolean;
	readonly onEdit?: () => void;
	readonly onClose?: () => void;
	readonly onAddTracker?: () => void;
	readonly onNavigate?: (href: string) => void;
};

function Harness(props: HarnessProps) {
	const triggerRef = useRef<HTMLButtonElement>(null);
	const [isOpen, setIsOpen] = useState(false);
	return (
		<>
			<button
				type="button"
				ref={triggerRef}
				aria-expanded={isOpen}
				aria-label="Open navigation"
				onClick={() => setIsOpen(true)}
			/>
			<MobileDrawer
				isPro={false}
				isOpen={isOpen}
				activeKey={null}
				session={session}
				manageApps={null}
				appSwitcher={null}
				activeFixed="home"
				drawerId="test-drawer"
				activeSettings={false}
				triggerRef={triggerRef}
				onOpenSearch={() => undefined}
				onOpen={() => setIsOpen(true)}
				onEdit={() => props.onEdit?.()}
				onNavigateSettings={() => undefined}
				swipeToOpen={props.hasDrawer ?? true}
				onAddTracker={() => props.onAddTracker?.()}
				onNavigate={(href) => props.onNavigate?.(href)}
				assistant={{ attention: 0, mood: "idle", onOpen: () => undefined }}
				onClose={() => {
					props.onClose?.();
					setIsOpen(false);
				}}
				destinations={{ more: [], primary: [], status: "ready", pages: [journal] }}
			/>
		</>
	);
}

const openDrawer = () => {
	const trigger = screen.getByRole("button", { name: "Open navigation" });
	trigger.focus();
	fireEvent.click(trigger);
	return Effect.runPromise(
		Effect.map(
			Effect.promise(() => screen.findByRole("dialog", { name: "Navigation" })),
			(dialog) => ({ dialog, trigger }),
		),
	);
};

describe("mobile drawer", () => {
	it.live(
		"closes on Escape, restores focus, and releases body scrolling",
		() =>
			Effect.gen(function* () {
				render(<Harness />, { wrapper: wrapper });
				const { dialog, trigger } = yield* Effect.promise(() => openDrawer());

				yield* Effect.promise(() =>
					waitFor(() => expect(document.body.style.overflowY).toBe("hidden")),
				);
				fireEvent.keyDown(dialog, { key: "Escape" });

				yield* Effect.promise(() =>
					waitFor(() => expect(document.activeElement === trigger).toBe(true)),
				);
				expect(screen.queryByRole("dialog", { name: "Navigation" })).toBeNull();
				yield* Effect.promise(() => waitFor(() => expect(document.body.style.overflowY).toBe("")));
			}),
		testTimeout,
	);

	it.live(
		"passes an axe pass while open",
		() =>
			Effect.gen(function* () {
				render(<Harness />, { wrapper: wrapper });
				yield* Effect.promise(() => openDrawer());

				const results = yield* Effect.promise(() =>
					axe.run(document.body, { rules: { "color-contrast": { enabled: false } } }),
				);

				expect(results.violations.map((violation) => violation.id)).toEqual([]);
			}),
		testTimeout,
	);

	it("only enables the drawer swipe on routes with drawer intent", () => {
		const view = render(<Harness hasDrawer={false} />, { wrapper });
		expect(screen.queryByTestId("edge-gesture")).toBeNull();
		view.rerender(<Harness />);
		expect(screen.getByTestId("edge-gesture")).toBeTruthy();
	});

	it.live(
		"closes before navigating, opening the editor, or adding a tracker",
		() =>
			Effect.gen(function* () {
				const events: Array<{ readonly event: string; readonly open: boolean }> = [];
				const record = (event: string) =>
					events.push({
						event,
						open: screen.queryByRole("dialog", { name: "Navigation" }) !== null,
					});
				render(
					<Harness
						onNavigate={record}
						onEdit={() => record("edit")}
						onAddTracker={() => record("add")}
					/>,
					{ wrapper },
				);
				yield* Effect.promise(() => openDrawer());

				fireEvent.click(screen.getByRole("link", { name: "Journal" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(events).toEqual([{ open: false, event: "/p/test/journal" }])),
				);
				yield* Effect.promise(() => waitFor(() => expect(document.body.style.overflow).toBe("")));

				yield* Effect.promise(() => openDrawer());
				fireEvent.click(screen.getByRole("button", { name: "Edit Pages section" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(events.at(-1)).toEqual({ open: false, event: "edit" })),
				);

				yield* Effect.promise(() => openDrawer());
				fireEvent.click(screen.getByRole("button", { name: "Add tracker" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(events.at(-1)).toEqual({ open: false, event: "add" })),
				);
			}),
		testTimeout,
	);
});
