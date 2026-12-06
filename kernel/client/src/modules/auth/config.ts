import type { SystemConfigResponse } from "@ryot-app/contract/modules/system/contract";

// WebAuthn relying party IDs must be domain names, so IP-address servers cannot offer passkeys.
const isIpAddressHost = (hostname: string) =>
	hostname.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname);

export const deriveAuthMethods = (config: SystemConfigResponse) => ({
	emailSignIn: !config.auth.localAuthDisabled,
	emailSignUp: !config.auth.localAuthDisabled && config.auth.signupAllowed,
	oidc: config.auth.oidcEnabled ? { buttonLabel: config.auth.oidcButtonLabel } : undefined,
	passkeys:
		!config.auth.localAuthDisabled && !isIpAddressHost(new URL(config.frontendOrigin).hostname),
});
