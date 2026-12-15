import { describe, expect } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { ActivityTray, type ActivityTrayEntry } from "./activity-tray";
import { render } from "./i18n.test-support";

const trayWith = (entries: ReadonlyArray<ActivityTrayEntry>) => (
	<ActivityTray
		compact={false}
		announcement=""
		entries={entries}
		safeAreaBottom={0}
		label={testText("Background activity")}
	/>
);

describe("ActivityTray", () => {
	it("renders attributed entries as text with one polite announcement region", () => {
		const calls: string[] = [];
		render(
			<ActivityTray
				compact={false}
				safeAreaBottom={0}
				label={testText("Background activity")}
				announcement="Journal: Logged entry 3 saved"
				entries={[
					{
						id: "a",
						tone: "error",
						source: "Journal",
						onDismiss: () => calls.push("dismiss"),
						status: "Couldn't confirm this was saved.",
						title: testText("<img src=x onerror=alert(1)>"),
						action: { label: testText("Retry"), onClick: () => calls.push("retry") },
					},
					{
						id: "b",
						tone: "pending",
						source: "Tasks",
						status: "Saving…",
						title: testText("Inbox"),
					},
				]}
			/>,
		);

		const tray = screen.getByRole("region", { name: "Background activity" });
		expect(tray.querySelector("img")).toBeNull();
		const entry = within(tray).getByRole("article", {
			name: "Journal: <img src=x onerror=alert(1)>",
		});
		expect(within(entry).getByText("<img src=x onerror=alert(1)>")).toBeDefined();
		expect(within(entry).getByText("Journal")).toBeDefined();
		fireEvent.click(within(entry).getByRole("button", { name: "Retry" }));
		fireEvent.click(
			within(entry).getByRole("button", { name: "Dismiss <img src=x onerror=alert(1)>" }),
		);
		expect(calls).toEqual(["retry", "dismiss"]);

		const pending = within(tray).getByRole("article", { name: "Tasks: Inbox" });
		expect(within(pending).queryAllByRole("button")).toEqual([]);

		expect(
			within(tray)
				.getAllByRole("article")
				.map((toast) => toast.getAttribute("aria-label")),
		).toEqual(["Tasks: Inbox", "Journal: <img src=x onerror=alert(1)>"]);

		const live = [...tray.querySelectorAll("[aria-live]:not([aria-live='off'])")];
		expect(live.map((region) => region.getAttribute("aria-live"))).toEqual(["polite"]);
		expect(live[0]?.textContent).toBe("Journal: Logged entry 3 saved");
	});

	it.live(
		"updates entries in place and drops removed ones without dismissing them",
		() =>
			Effect.gen(function* () {
				const calls: string[] = [];
				const entry = (status: string) => ({
					status,
					id: "a",
					source: "Journal",
					tone: "pending" as const,
					title: testText("Entry"),
					onDismiss: () => calls.push("dismiss"),
				});
				const view = render(trayWith([entry("Saving…")]));

				view.rerender(trayWith([entry("Saved")]));
				expect(screen.getByRole("article", { name: "Journal: Entry" }).textContent).toContain(
					"Saved",
				);

				view.rerender(trayWith([]));
				yield* Effect.promise(() => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()));
				expect(calls).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"dismisses a timed entry once its timeout passes, even across updates",
		() =>
			Effect.gen(function* () {
				const calls: string[] = [];
				const entry = (status: string) => ({
					status,
					id: "a",
					timeout: 50,
					source: "Home",
					tone: "success" as const,
					title: testText("Pinned"),
					onDismiss: () => calls.push("dismiss"),
				});
				const view = render(trayWith([entry("Saved")]));
				view.rerender(trayWith([entry("Saved")]));
				yield* Effect.promise(() => waitFor(() => expect(calls).toEqual(["dismiss"])));
			}),
		testTimeout,
	);

	it("anchors a compact tray above the bottom safe area", () => {
		render(
			<ActivityTray
				compact
				entries={[]}
				announcement=""
				safeAreaBottom={34}
				label={testText("Background activity")}
			/>,
		);
		const tray = screen.getByRole("region", { name: "Background activity" });
		expect(tray.style.paddingBottom).toBe("46px");
	});
});
