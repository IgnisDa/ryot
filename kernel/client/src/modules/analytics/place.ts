import {
	USAGE_PLACE_HEADER,
	UsagePlace,
	type UsageScreen,
} from "@ryot-io/contract/modules/account/usage";
import { Option, Schema } from "effect";
import { createContext, useContext } from "react";

import type { ApiScope } from "#/api/scope";

const screens: Readonly<Record<string, UsageScreen>> = {
	e: "item",
	v: "list",
	p: "plugin",
	home: "home",
	trackers: "trackers",
	settings: "settings",
	assistant: "assistant",
};

export const usageScreen = (pathname: string): UsageScreen =>
	screens[pathname.split("/")[1] ?? ""] ?? "other";

const decodeArrival = Schema.decodeUnknownOption(Schema.Struct({ ryotPlace: UsagePlace }));

/** The control that opened the current page, or the screen itself when none is recorded. */
export const currentUsagePlace = (): undefined | UsagePlace =>
	typeof window === "undefined"
		? undefined
		: Option.match(decodeArrival(window.history.state), {
				onSome: ({ ryotPlace }) => ryotPlace,
				onNone: () => usageScreen(window.location.pathname),
			});

export const usagePlaceHeaders = (scope: ApiScope): Record<string, string> => {
	const place = scope.place ?? currentUsagePlace();
	return place === undefined ? {} : { [USAGE_PLACE_HEADER]: place };
};

/** Names the control whose links and forms are inside it, when that says more than the screen does. */
export const UsagePlaceContext = createContext<undefined | UsagePlace>(undefined);

export const useUsagePlace = () => useContext(UsagePlaceContext);
