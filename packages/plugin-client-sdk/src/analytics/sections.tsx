import type { ReportingSelection } from "@ryot-io/contract/modules/analytics/reporting";
import type { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { useValueChange } from "@ryot-io/plugin-ui-sdk";
import { useState } from "react";

import {
	ClientSection,
	type ClientSectionRegistration,
	type LocalPluginReference,
	sectionReference,
	useClientSections,
} from "../sections/sections";

export type AnalyticsSectionProps = {
	readonly timeZone: TimeZone;
	readonly selection: ReportingSelection;
	readonly reference: LocalPluginReference;
};

export const useDrillRequest = <Request,>(scope: AnalyticsSectionProps) => {
	const [request, setRequest] = useState<null | Request>(null);
	useValueChange(JSON.stringify([scope.reference.pluginId, scope.timeZone, scope.selection]), () =>
		setRequest(null),
	);
	return [request, setRequest] as const;
};

export const useAnalyticsSections = () => useClientSections("analytics");

export const AnalyticsSection = ({
	timeZone,
	selection,
	registration,
}: {
	readonly timeZone: TimeZone;
	readonly selection: ReportingSelection;
	readonly registration: ClientSectionRegistration<AnalyticsSectionProps>;
}) => (
	<ClientSection
		registration={registration}
		props={{ timeZone, selection, reference: sectionReference(registration) }}
	/>
);
