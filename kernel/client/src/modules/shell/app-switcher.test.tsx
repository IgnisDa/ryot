import { describe, expect } from "bun:test";

import type { AppProfile } from "@ryot-io/contract/modules/applications/profiles";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, render, screen } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { testI18nWrapper } from "#/modules/i18n/provider.test-support";
import {
	type ActiveApp,
	AppSwitcher,
	MissingAppNotice,
	resolveActiveApp,
} from "#/modules/shell/app-switcher";

const wrapper = testI18nWrapper();

const app = (id: string, name: string, isDefault = false): AppProfile => ({
	id,
	name,
	isDefault,
	rule: null,
	revision: 1,
	start: "home",
	readOnly: false,
	theme: "inherit",
});

const personal = app("personal", "Personal", true);
const work = app("work", "Work");
const retry = () => undefined;

describe("resolveActiveApp", () => {
	const loaded = { refetch: retry, status: "success", data: { apps: [personal, work] } };

	it("opens the default app without a selection and the selected app otherwise", () => {
		expect(resolveActiveApp(null, loaded)).toEqual({
			app: personal,
			status: "ready",
			apps: [personal, work],
		});
		expect(resolveActiveApp("work", loaded)).toMatchObject({ app: work, status: "ready" });
	});

	it("reports a deleted selection and a failed lookup for a selection as missing", () => {
		expect(resolveActiveApp("gone", loaded)).toEqual({ status: "missing" });
		const failed = { refetch: retry, status: "error", data: undefined };
		expect(resolveActiveApp("gone", failed)).toEqual({ status: "missing" });
		expect(resolveActiveApp(null, failed)).toEqual({ retry, status: "error" });
		expect(resolveActiveApp(null, { refetch: retry, data: undefined, status: "pending" })).toEqual({
			status: "loading",
		});
	});
});

const renderSwitcher = (active: ActiveApp) => {
	const launched: string[] = [];
	render(<AppSwitcher active={active} onLaunch={(href) => launched.push(href)} />, { wrapper });
	return launched;
};

describe("AppSwitcher", () => {
	it.live(
		"shows the open app and launches other apps and app management by URL",
		() =>
			Effect.gen(function* () {
				const launched = renderSwitcher({ app: work, status: "ready", apps: [personal, work] });

				fireEvent.click(screen.getByRole("button", { name: "Work, switch app" }));
				expect(
					(yield* Effect.promise(() =>
						screen.findByRole("menuitemradio", { name: "Work" }),
					)).getAttribute("aria-checked"),
				).toBe("true");
				fireEvent.click(screen.getByRole("menuitemradio", { name: "Personal" }));
				fireEvent.click(screen.getByRole("button", { name: "Work, switch app" }));
				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("menuitem", { name: "Manage apps" })),
				);
				expect(launched).toEqual(["/home", "/applications"]);
			}),
		testTimeout,
	);

	it.live(
		"offers a retry when apps fail to load",
		() =>
			Effect.sync(() => {
				let retried = 0;
				renderSwitcher({ status: "error", retry: () => retried++ });
				fireEvent.click(screen.getByRole("button", { name: "Try again" }));
				expect(retried).toBe(1);
			}),
		testTimeout,
	);
});

it.live(
	"recovers from a missing app with full page links to Home and app management",
	() =>
		Effect.sync(() => {
			render(<MissingAppNotice />, { wrapper });
			expect(screen.getByRole("alert").textContent).toContain("This app isn't available anymore.");
			expect(screen.getByRole("link", { name: "Go to Home" }).getAttribute("href")).toBe("/home");
			expect(screen.getByRole("link", { name: "Manage apps" }).getAttribute("href")).toBe(
				"/applications",
			);
		}),
	testTimeout,
);
