import { mountPluginPage, routeLocation } from "@ryot-io/plugin-client-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { waitFor } from "@testing-library/dom";
import type { ReactNode } from "react";

import { fitnessCatalogs, fitnessSavedViewPage } from "./test-text";

export const mountDialogInPluginPage = (render: () => ReactNode) =>
	Effect.gen(function* () {
		const page = mountPluginPage(() => <>{render()}</>, {
			catalogs: fitnessCatalogs,
			location: routeLocation("/test"),
			page: fitnessSavedViewPage({
				settings: {},
				savedViewId: "test-view",
				rendererName: "test-view",
				dataSources: { queries: {} },
			}),
		});
		yield* Effect.promise(() =>
			waitFor(() => {
				if (document.querySelector('[role="dialog"]') === null) {
					throw new Error("Expected a dialog to render");
				}
			}),
		);
		return page;
	});
