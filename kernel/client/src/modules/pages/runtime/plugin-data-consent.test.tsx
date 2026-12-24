import { afterEach, expect, test } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { TestKernelI18nProvider } from "#/modules/i18n/provider.test-support";

import { HomeDataConsent } from "./plugin-data-consent";

afterEach(cleanup);

const plugins = ["Garden", "Climate", "Kitchen"].map((name) => ({
	id: name,
	icon: "puzzle",
	name: testText(name),
}));

const consentProps = (count: number) => {
	const actions: string[] = [];
	return {
		actions,
		props: {
			open: false,
			error: null,
			pending: false,
			compact: false,
			disabled: false,
			plugins: plugins.slice(0, count),
			onAllow: () => {
				actions.push("allow");
			},
			onDecline: () => {
				actions.push("decline");
			},
		},
	};
};

const mountHome = (count: number, open = false) => {
	const { props, actions } = consentProps(count);
	render(
		<TestKernelI18nProvider>
			<HomeDataConsent {...props} open={open} />
		</TestKernelI18nProvider>,
	);
	return actions;
};

test("Home asks for a review before plugins can be allowed", () => {
	const actions = mountHome(2);
	expect(screen.getByText("Garden and Climate need access to your data")).not.toBeNull();
	expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Review" }));
	const dialog = within(
		screen.getByRole("dialog", { name: "Allow these plugins to use your data?" }),
	);
	expect(dialog.getByText("Garden")).not.toBeNull();
	expect(dialog.getByText("Climate")).not.toBeNull();
	fireEvent.click(dialog.getByRole("button", { name: "Allow" }));
	expect(actions).toEqual(["allow"]);
});

test("a question that opened by itself stays closed after Not now", () => {
	const actions = mountHome(1, true);
	expect(screen.getByText("Garden needs access to your data")).not.toBeNull();
	expect(screen.getByRole("dialog", { name: "Allow Garden to use your data?" })).not.toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Not now" }));
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(actions).toEqual(["decline"]);
});
