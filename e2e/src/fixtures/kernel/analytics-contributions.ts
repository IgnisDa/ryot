import type { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";

import { manifestText } from "~/fixtures/kernel/manifest-text";

import type { Client } from "./auth";
import { compilePluginPackage, type PluginPackageInput } from "./compiled-package";
import { installPrivatePluginPackage, settledPrivateInstallation } from "./private-plugin";
import { encodePluginSourceFiles, testPluginManifest, testPluginPackageId } from "./test-plugin";

const sectionSource = (marker: string, fails: boolean) => `
import type { AnalyticsSectionProps } from "@ryot-io/plugin-client-sdk/plugin";
import { useEffect } from "react";
${fails ? "let mountFailed = false;" : ""}
export default function Section({ reference, selection, timeZone }: AnalyticsSectionProps) {
  useEffect(() => {
    ${fails ? 'if (!mountFailed) { mountFailed = true; throw new Error("Fixture mount failure"); }' : ""}
    document.documentElement.setAttribute(${JSON.stringify(`data-mounted-${marker}`)}, "true");
    return () => document.documentElement.removeAttribute(${JSON.stringify(`data-mounted-${marker}`)});
  }, []);
  ${fails ? 'if (selection.grouping !== "year") throw new Error("Fixture render failure");' : ""}
  return <section aria-label=${JSON.stringify(marker)}>
    <h2>${marker}</h2>
    <output data-testid="analytics-owner">{reference.pluginId}</output>
    <output data-testid="analytics-zone">{timeZone}</output>
    <output data-testid="analytics-selection">{JSON.stringify(selection)}</output>
  </section>;
}
`;

const homeSectionSource = `
import type { HomeSectionProps } from "@ryot-io/plugin-client-sdk/plugin";

export default function Glance({ reference }: HomeSectionProps) {
  return <output data-testid="home-owner">{reference.pluginId}</output>;
}
`;

export const analyticsContributionPackage = Effect.fn(function* (
	input: {
		readonly revision?: string;
		readonly packageId?: PluginPackageId;
		readonly dependency?: PluginPackageId;
	} = {},
) {
	const source: PluginPackageInput = {
		files: encodePluginSourceFiles({
			"client/entries/glance.tsx": homeSectionSource,
			"client/entries/failure.tsx": sectionSource("failure", true),
			"client/entries/activity.tsx": sectionSource(
				`activity-${input.revision ?? "initial"}`,
				false,
			),
		}),
		manifest: testPluginManifest({
			pluginSlug: `analytics-${yield* randomUuid}`,
			packageId: input.packageId ?? testPluginPackageId(),
			...(input.dependency === undefined
				? {}
				: { dependencies: { required: { scope: "user", packageId: input.dependency } } }),
			clientDefinition: {
				homeView: null,
				homeSections: {
					glance: {
						icon: "box",
						sortOrder: 0,
						exportName: "glance",
						name: manifestText("Fixture glance"),
					},
				},
				analyticsSections: {
					failure: {
						icon: "box",
						sortOrder: 1,
						exportName: "failure",
						name: manifestText("Fixture failure"),
					},
					activity: {
						icon: "box",
						sortOrder: 0,
						exportName: "activity",
						name: manifestText("Fixture activity"),
					},
				},
				exports: {
					glance: {
						kind: "home-section",
						entry: "client/entries/glance.tsx",
						automaticEntityPresentations: false,
					},
					failure: {
						kind: "analytics-section",
						entry: "client/entries/failure.tsx",
						automaticEntityPresentations: false,
					},
					activity: {
						kind: "analytics-section",
						automaticEntityPresentations: false,
						entry: "client/entries/activity.tsx",
					},
				},
			},
		}),
	};
	return source;
});

export const installAnalyticsContribution = Effect.fn(function* (
	client: Client,
	input?: PluginPackageInput,
) {
	const source = input ?? (yield* analyticsContributionPackage());
	const pluginPackage = yield* compilePluginPackage(source);
	const installed = yield* installPrivatePluginPackage({ client, config: {}, pluginPackage });
	const installation = yield* settledPrivateInstallation(client, installed.id);
	return {
		source,
		installation,
		pluginPackage,
		pluginId: installed.pluginId,
		installationId: installed.id,
	};
});
