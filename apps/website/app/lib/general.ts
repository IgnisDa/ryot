import { initializePaddle } from "@paddle/paddle-js";
import { formattersFor } from "@ryot-io/i18n/formatters";
import { QueryClient, useQuery } from "@tanstack/react-query";
import { $path } from "safe-routes";
import { withFragment, withQuery } from "ufo";

import { configDataSchema } from "./config";

export const contactEmail = "ignisda2001@gmail.com";
export const startUrl = withFragment($path("/"), "start-here");
export const docsUrl = "https://docs.ryot.io";
export const installGuideUrl = `${docsUrl}/getting-started/installation.html`;
export const pluginGuideUrl = `${docsUrl}/plugins/authoring/quick-start.html`;
export const demoUrl = "https://demo.ryot.io/demo";
export const discordUrl = "https://discord.gg/D9XTg2a7R8";
export const githubUrl = "https://github.com/IgnisDa/ryot";

export const formatLongDate = (naiveDate: string) =>
	new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", dateStyle: "long" }).format(
		new Date(`${naiveDate}T00:00:00Z`),
	);

export const formatList = (items: readonly string[]) =>
	formattersFor("en-US").list({ type: "conjunction" }).format(items);

export const getSafeRedirectPath = (value: unknown, prefix = "/") => {
	if (typeof value !== "string") {
		return undefined;
	}
	if (!value.startsWith(prefix) || value.startsWith("//") || value.includes("\\")) {
		return undefined;
	}
	return /[\t\n\r]/.test(value) ? undefined : value;
};

export const getLoginUrl = (redirectTo: string) =>
	withFragment(withQuery($path("/"), { redirectTo }), "start-here");

export const initializePaddleForApplication = (
	clientToken: string,
	isSandbox: boolean,
	paddleCustomerId?: null | string,
) =>
	initializePaddle({
		token: clientToken,
		environment: isSandbox ? "sandbox" : undefined,
		pwCustomer: { id: paddleCustomerId ?? undefined },
	});

export const queryClient = new QueryClient({
	defaultOptions: { queries: { placeholderData: (prev: unknown) => prev } },
});

export const useConfigData = () =>
	useQuery({
		queryKey: ["websiteConfig"],
		// @effect-diagnostics-next-line asyncFunction:off -- TanStack Query owns the Promise-returning queryFn contract.
		queryFn: async () => {
			const response = await fetch("/api/config");
			if (!response.ok) {
				throw new Error("Failed to fetch config");
			}
			return configDataSchema.parse(await response.json());
		},
	});
