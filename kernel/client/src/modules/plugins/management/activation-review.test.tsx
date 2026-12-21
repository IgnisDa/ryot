import { expect } from "bun:test";

import type { PluginActivationReview } from "@ryot-io/contract/modules/plugins/schemas";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { testCatalog } from "@ryot-io/plugin-client-sdk/testing";
import { render, screen, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";

import { testI18nWrapper } from "#/modules/i18n/provider.test-support";
import { ActivationReview, ReviewI18n } from "#/modules/plugins/management/activation-review";
import {
	managedInstallation,
	pendingActivation,
} from "#/modules/plugins/management/service.test-fixtures";

it("discloses unrestricted website access, connected accounts, and the named private dependency", () => {
	const { metadata, catalogs } = pendingActivation().review;
	const review: PluginActivationReview = {
		metadata,
		catalogs,
		changes: [
			{ kind: "site", origin: "https://*" },
			{ kind: "capability", capability: "getOAuthAccessToken" },
			{
				kind: "plugin-dependency",
				reference: { scope: "user", packageId: PluginPackageId.make("test/whiskey") },
			},
		],
	};
	const view = render(
		<ReviewI18n review={review}>
			<ActivationReview review={review} installations={[managedInstallation()]} />
		</ReviewI18n>,
		{ wrapper: testI18nWrapper([testCatalog("private-owner", { "plugin.name": "Whiskey" })]) },
	);
	const changes = within(
		screen.getByRole("heading", { name: "What it can do" }).parentElement ?? document.body,
	);
	expect(changes.getByText("Any website")).toBeTruthy();
	expect(changes.getByText("Uses your connected accounts")).toBeTruthy();
	expect(changes.getByText("Whiskey")).toBeTruthy();
	expect(changes.getByText("Uses its data")).toBeTruthy();
	expect(view.container.textContent).not.toContain("test/whiskey");
});
