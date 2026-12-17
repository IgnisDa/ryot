import { describe, expect, it } from "bun:test";

import type { SystemConfigResponse } from "@ryot-io/contract/modules/system/contract";

import { deriveAuthMethods } from "#/modules/auth/config";

const systemConfig = (
	auth: SystemConfigResponse["auth"],
	frontendOrigin = "http://localhost:3000",
): SystemConfigResponse => ({
	auth,
	analytics: {},
	frontendOrigin,
	entitlements: [],
	version: "v1.0.0",
	deployment: "self-hosted",
	minimumClientVersion: "1.0.0-0",
	notifications: { smtpEnabled: false },
	fileStorage: { temporaryUploadProvider: "local", preferredPermanentUploadProvider: "local" },
});

describe("authentication config", () => {
	it("derives enabled local and OIDC methods", () => {
		expect(
			deriveAuthMethods(
				systemConfig({
					oidcEnabled: true,
					signupAllowed: true,
					localAuthDisabled: false,
					oidcButtonLabel: "Company login",
				}),
			),
		).toEqual({
			passkeys: true,
			emailSignIn: true,
			emailSignUp: true,
			oidc: { buttonLabel: "Company login" },
		});
	});

	it("does not expose disabled methods", () => {
		expect(
			deriveAuthMethods(
				systemConfig({ oidcEnabled: false, signupAllowed: true, localAuthDisabled: true }),
			),
		).toEqual({ oidc: undefined, passkeys: false, emailSignIn: false, emailSignUp: false });
	});

	it("does not offer passkeys at IP-address origins", () => {
		const auth = { oidcEnabled: false, signupAllowed: true, localAuthDisabled: false };
		for (const origin of ["https://192.168.1.50", "http://127.0.0.1:8000", "https://[::1]:8000"]) {
			expect(deriveAuthMethods(systemConfig(auth, origin)).passkeys).toBe(false);
		}
		expect(deriveAuthMethods(systemConfig(auth, "https://ryot.example.com")).passkeys).toBe(true);
	});
});
