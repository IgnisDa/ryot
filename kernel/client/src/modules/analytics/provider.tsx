import { useRouterState } from "@tanstack/react-router";
import { Effect, type ManagedRuntime } from "effect";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useEffectEvent,
} from "react";

import {
	analyticsPath,
	type UmamiCollectionType,
	type UmamiEvent,
	type UmamiSettings,
} from "#/modules/analytics/payload";
import { AnalyticsService } from "#/modules/analytics/service";

type TrackEvent = (name: string, data?: Readonly<Record<string, string>>) => void;

const AnalyticsContext = createContext<TrackEvent>(() => undefined);

export function AnalyticsProvider(props: {
	readonly userId: string;
	readonly serverUrl: string;
	readonly children: ReactNode;
	readonly settings: undefined | UmamiSettings;
	readonly runtime: ManagedRuntime.ManagedRuntime<AnalyticsService, never>;
}) {
	const { userId, runtime, settings, serverUrl } = props;
	const path = useRouterState({
		select: (state) => {
			const match = state.matches.at(-1);
			return match === undefined ? "/" : analyticsPath(match.fullPath, match.params);
		},
	});

	const hostUrl = settings?.hostUrl;
	const websiteId = settings?.websiteId;

	const send = useCallback(
		(type: UmamiCollectionType, event: UmamiEvent) => {
			if (hostUrl === undefined || websiteId === undefined) {
				return;
			}
			runtime.runFork(
				Effect.flatMap(AnalyticsService, (service) =>
					service.send({
						type,
						event,
						serverUrl,
						distinctId: userId,
						settings: { hostUrl, websiteId },
					}),
				),
			);
		},
		[hostUrl, runtime, serverUrl, userId, websiteId],
	);

	const currentUrl = useEffectEvent(() => path);

	useEffect(() => {
		send("event", { url: path });
	}, [path, send]);

	useEffect(() => {
		send("identify", { url: currentUrl() });
	}, [send]);

	const track = useCallback<TrackEvent>(
		(name, data) => send("event", { name, data, url: path }),
		[path, send],
	);

	return <AnalyticsContext value={track}>{props.children}</AnalyticsContext>;
}

export const useTrackEvent = () => useContext(AnalyticsContext);
