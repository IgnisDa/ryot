import type { ClientCompositionDocument } from "@ryot-io/contract/modules/pages/schemas";
import type { Text } from "@ryot-io/i18n/text";
import type { PluginOperationRequest } from "@ryot-io/plugin-client-contract";
import type { RyotClient } from "@ryot-io/plugin-client-sdk";
import type { Effect } from "effect";
import type { ReactNode, RefObject } from "react";

import type { ServerOrigin } from "#/api/origin";
import type { BackInterceptors } from "#/modules/navigation/back-interceptors";
import type { PluginOperationDispatchOutcome } from "#/modules/pages/bridge/operations";
import type {
	PluginBridgeHostHandlers,
	servedCatalogRegistry,
} from "#/modules/pages/bridge/session";
import type { PreviewCapture } from "#/modules/pages/capture/service";
import type { PageHeaderPublication, PageScreenReadiness } from "#/modules/shell/page-presentation";
import type { ThemeStore } from "#/modules/theme/store";

export type PageIframeHostProps = PluginBridgeHostHandlers & {
	readonly title: Text;
	readonly active: boolean;
	readonly inert?: boolean;
	readonly theme: ThemeStore;
	readonly recovery?: ReactNode;
	readonly serverUrl: ServerOrigin;
	readonly preservePicker?: boolean;
	readonly chromeLeading: ReactNode;
	readonly onReloadCurrent: () => void;
	readonly freshnessCheckRevision: number;
	readonly onReleaseResources: () => void;
	/** Inside a kernel screen: a preview that stays put, or inline content sized to its height. */
	readonly embedded?: "inline" | "preview";
	readonly backInterceptors: BackInterceptors;
	readonly chromeTriggerRef: RefObject<null | HTMLElement>;
	readonly onHeader: (header: PageHeaderPublication) => void;
	readonly mutationCompleted: RyotClient["mutationCompleted"];
	readonly onCheckFreshness: () => Effect.Effect<boolean, Error>;
	readonly subscribeResume?: (resumed: () => void) => () => void;
	readonly onScreenState: (state: null | PageScreenReadiness) => void;
	readonly servedCatalogs?: Parameters<typeof servedCatalogRegistry>[1];
	readonly onLoadDocument: () => Effect.Effect<ClientCompositionDocument, Error>;
	readonly onFlushReady: (flush: undefined | (() => Effect.Effect<boolean>)) => void;
	readonly onCaptureReady?: undefined | ((capture: undefined | PreviewCapture) => void);
	readonly onInvokeOperation: (
		request: PluginOperationRequest,
	) => Effect.Effect<PluginOperationDispatchOutcome>;
};
