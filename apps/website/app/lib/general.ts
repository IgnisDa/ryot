import { initializePaddle } from "@paddle/paddle-js";
import { QueryClient, useQuery } from "@tanstack/react-query";
import { $path } from "safe-routes";
import { withFragment, withQuery } from "ufo";
import type { TPrices } from "./config.server";

export const contactEmail = "ignisda2001@gmail.com";
export const startUrl = withFragment($path("/"), "start-here");
export const logoUrl = "/icon.png";

export const getSafeRedirectPath = (value: unknown, prefix = "/") => {
	if (typeof value !== "string") return undefined;
	if (!value.startsWith(prefix) || value.startsWith("//")) return undefined;
	if (value.includes("\\")) return undefined;
	if (/[\t\n\r]/.test(value)) return undefined;
	return value;
};

export const getLoginUrl = (redirectTo: string) =>
	withFragment(withQuery($path("/"), { redirectTo }), "start-here");

export const initializePaddleForApplication = (
	clientToken: string,
	isSandbox: boolean,
	paddleCustomerId?: string | null,
) =>
	initializePaddle({
		token: clientToken,
		environment: isSandbox ? "sandbox" : undefined,
		pwCustomer: { id: paddleCustomerId || undefined },
	});

export const queryClient = new QueryClient({
	defaultOptions: { queries: { placeholderData: (prev: unknown) => prev } },
});

export const configQueryKey = ["websiteConfig"];

export const useConfigData = () =>
	useQuery({
		queryKey: configQueryKey,
		queryFn: async () => {
			const response = await fetch("/api/config");
			if (!response.ok) throw new Error("Failed to fetch config");
			return response.json() as Promise<{
				prices: TPrices;
				isSandbox: boolean;
				clientToken: string;
				isLoggedIn: boolean;
				turnstileSiteKey: string;
			}>;
		},
	});
