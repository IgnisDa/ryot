import { describe, expect, it } from "bun:test";

import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { testKernelText, testText } from "@ryot-io/kernel-messages/testing";

import { importRunSourceKey, importSourceName, ingestionSetupSteps } from "./run-presentation";

describe("import run source names", () => {
	it("names a run after the source of its own installation", () => {
		const names = new Map([
			[importRunSourceKey("first", "common"), testText("First Source")],
			[importRunSourceKey("second", "common"), testText("Second Source")],
		]);
		const name = (pluginInstallationId: null | string) =>
			importSourceName(testKernelText, { source: "common", pluginInstallationId }, names);

		expect<string>(name("second")).toBe("Second Source");
		expect<string>(name(null)).toBe("Unknown source");
	});
});

describe("import setup steps", () => {
	it("asks for an OAuth client ID and secret together, apart from other settings", () => {
		const steps = ingestionSetupSteps(
			[
				{ key: "CLIENT_ID", code: "oauth-client-required" },
				{ key: "CLIENT_SECRET", code: "oauth-client-required" },
				{
					key: "API_KEY",
					code: "configuration-required",
					label: kernelMessage("client.auth.two-factor.backup-code"),
				},
			],
			"user",
		);

		expect(steps.map(({ message }) => String(testKernelText(message)))).toEqual([
			"Add CLIENT_ID and CLIENT_SECRET in this plugin's configuration.",
			"Add Backup code in this plugin's configuration.",
		]);
	});
});
