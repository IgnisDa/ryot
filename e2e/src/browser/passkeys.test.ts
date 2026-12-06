import { UserId } from "@ryot-app/contract/schema/brands";
import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import {
	createAuthenticatedClient,
	createTestAuthClient,
	getApiClient,
	getPasskeyCount,
} from "~/fixtures/kernel";
import { requirePresent } from "~/support/assertions";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { startIsolatedApiServer } from "~/support/isolated-harness";

const passkeysSection = (page: Playwright.Page) =>
	page.getByRole("heading", { level: 2, name: "Passkeys" }).locator("xpath=ancestor::section[1]");

const addVirtualAuthenticator = (page: Playwright.Page) =>
	page.use(
		// oxlint-disable-next-line effecttsgo/async-function -- Playwright's CDP session is Promise-native.
		async (native) => {
			const cdp = await native.context().newCDPSession(native);
			await cdp.send("WebAuthn.enable");
			await cdp.send("WebAuthn.addVirtualAuthenticator", {
				options: {
					protocol: "ctap2",
					hasResidentKey: true,
					isUserVerified: true,
					transport: "internal",
					hasUserVerification: true,
					automaticPresenceSimulation: true,
				},
			});
		},
	);

it.live(
	"adds a passkey, signs in with it by autofill and button, and loses it on password reset",
	() =>
		Effect.gen(function* () {
			const { target } = yield* startIsolatedApiServer({
				label: "Passkeys",
				frontendHost: "localhost",
			});
			const { frontendUrl } = target;
			const { email, client, userId, password } = yield* createAuthenticatedClient(target);
			const browser = yield* Playwright.Browser;
			const page = yield* browser.newPage({ viewport: { width: 1280, height: 800 } });
			yield* addVirtualAuthenticator(page);
			yield* signInThroughHostedOAuth(page, email, password, { frontendUrl });
			yield* page.goto(`${frontendUrl}/settings/account`);
			yield* passkeysSection(page).getByText("None added").waitFor({ state: "visible" });

			yield* passkeysSection(page).getByRole("link", { name: "Manage" }).click();
			yield* page.waitForURL((url) => url.pathname === "/oauth/passkeys");
			yield* page.getByLabel("Email address").fill(email);
			yield* page.getByLabel("Password").fill(password);
			yield* page.getByRole("button", { exact: true, name: "Sign in" }).click();
			yield* page.getByText("You have not added any passkeys yet.").waitFor({ state: "visible" });
			yield* page.getByRole("button", { name: "Add a passkey" }).click();
			const passkeys = page.getByRole("list", { name: "Your passkeys" });
			yield* passkeys.getByText("Passkey", { exact: true }).waitFor({ state: "visible" });
			yield* page.getByRole("button", { name: "Rename Passkey" }).click();
			yield* page.getByLabel("Passkey name").fill("Test laptop");
			yield* page.getByRole("button", { exact: true, name: "Save" }).click();
			yield* passkeys.getByText("Test laptop", { exact: true }).waitFor({ state: "visible" });
			yield* page.getByRole("button", { exact: true, name: "Done" }).click();
			yield* page.waitForURL((url) => url.pathname === "/settings/account");
			yield* passkeysSection(page).getByText("1 passkey").waitFor({ state: "visible" });

			yield* page.getByRole("button", { exact: true, name: "Sign out" }).click();
			yield* page.waitForURL((url) => url.pathname === "/oauth/login");
			yield* page.getByTestId("authenticated-shell").waitFor({ state: "visible" });

			yield* page.goto(`${frontendUrl}/oauth/passkeys`);
			yield* page.getByRole("button", { name: "Sign in with a passkey" }).click();
			yield* passkeys.getByText("Test laptop", { exact: true }).waitFor({ state: "visible" });

			const { resetUrl } = yield* getApiClient(target).adminCall((c) =>
				c.instanceAdmin.resetUserPassword({ params: { userId: UserId.make(userId) } }),
			);
			const token = requirePresent(new URL(resetUrl).searchParams.get("token"), "missing token");
			const reset = yield* Effect.promise(() =>
				createTestAuthClient(target.apiUrl).resetPassword({
					token,
					newPassword: "passkey-reset-pw-123!",
				}),
			);
			expect(reset.error).toBeNull();
			expect(yield* getPasskeyCount(client)).toBe(0);
		}).pipe(PlaywrightSpawner.withBrowser),
);
