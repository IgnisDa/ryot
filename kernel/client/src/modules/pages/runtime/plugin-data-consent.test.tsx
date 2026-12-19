import { afterEach, expect, test } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { TestKernelI18nProvider } from "#/modules/i18n/provider.test-support";

import { HomeDataConsent, PluginDataConsent } from "./plugin-data-consent";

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
			error: null,
			compact: false,
			disabled: false,
			plugins: plugins.slice(0, count),
			onAllow: () => {
				actions.push("allow");
			},
		},
	};
};

const mountHome = (count: number) => {
	const { props, actions } = consentProps(count);
	render(
		<TestKernelI18nProvider>
			<HomeDataConsent {...props} />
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
	expect(dialog.getByText("See the others' data on this page")).not.toBeNull();
	fireEvent.click(dialog.getByRole("button", { name: "Allow" }));
	expect(actions).toEqual(["allow"]);
});

test("choosing Not now on Home closes the review without allowing anything", () => {
	const actions = mountHome(1);
	expect(screen.getByText("Garden needs access to your data")).not.toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Review" }));
	expect(screen.getByRole("dialog", { name: "Allow Garden to use your data?" })).not.toBeNull();
	expect(screen.queryByText("See the others' data on this page")).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Not now" }));
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(actions).toEqual([]);
});

test("Home counts plugins once there are more than two", () => {
	mountHome(3);
	expect(screen.getByText("3 plugins need access to your data")).not.toBeNull();
});

test("a plugin page can be allowed or declined", () => {
	const { props, actions } = consentProps(1);
	render(
		<TestKernelI18nProvider>
			<PluginDataConsent
				{...props}
				draft={false}
				onDecline={() => {
					actions.push("decline");
				}}
			/>
		</TestKernelI18nProvider>,
	);
	expect(
		screen.getByRole("heading", { level: 1, name: "Allow Garden to use your data?" }),
	).not.toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Not now" }));
	fireEvent.click(screen.getByRole("button", { name: "Allow" }));
	expect(actions).toEqual(["decline", "allow"]);
});

test("a draft preview asks only to read data", () => {
	render(
		<TestKernelI18nProvider>
			<PluginDataConsent {...consentProps(1).props} draft onDecline={undefined} />
		</TestKernelI18nProvider>,
	);
	expect(
		screen.getByRole("heading", { name: "Allow this preview to use your data?" }),
	).not.toBeNull();
	expect(screen.queryByText("Add, change and delete records")).toBeNull();
	expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
});
