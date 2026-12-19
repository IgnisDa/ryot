import { type CatalogRegistry, registerCatalog } from "@ryot-io/i18n/catalog";
import { type Message, stampNamespace } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Match } from "effect";

import type { SandboxHostCapability } from "../scripts/wire";
import type { PluginAuthorityChange, PluginDataImpact } from "./authority";
import { ANY_HTTPS_ORIGIN } from "./http-origins";
import type { PluginClientCapability } from "./manifest";
import type { AuthoredSchemaText, ManifestText } from "./manifest-text";
import type { PluginPackageReference } from "./references";
import type { PluginActivationReview } from "./schemas";

/** The namespace a review's candidate manifest text renders under. */
export const REVIEW_NAMESPACE = "plugin-activation-review";

const REVIEW_BASE_NAMESPACE = "plugin-activation-review-base";

export type ActivationReviewRow = { readonly title: string; readonly details: readonly string[] };

type Reaction = Extract<PluginAuthorityChange, { readonly kind: "reaction" }>;

export const clientCapabilityLabels: Record<PluginClientCapability, Message> = {
	haptics: kernelMessage("client.permissions.haptics"),
	"keep-awake": kernelMessage("client.permissions.keep-awake"),
	"file-sharing": kernelMessage("client.permissions.file-sharing"),
	"live-activities": kernelMessage("client.permissions.live-activities"),
	"scheduled-alerts": kernelMessage("client.permissions.scheduled-alerts"),
};

const capabilities: Record<SandboxHostCapability, Message> = {
	log: kernelMessage("plugin-review.capability.log"),
	span: kernelMessage("plugin-review.capability.span"),
	scratch: kernelMessage("plugin-review.capability.scratch"),
	httpCall: kernelMessage("plugin-review.capability.http-call"),
	executeRyotql: kernelMessage("plugin-review.capability.execute-ryotql"),
	"artifact-read": kernelMessage("plugin-review.capability.artifact-read"),
	getCachedValue: kernelMessage("plugin-review.capability.get-cached-value"),
	setCachedValue: kernelMessage("plugin-review.capability.set-cached-value"),
	getEntitlements: kernelMessage("plugin-review.capability.get-entitlements"),
	getPluginConfig: kernelMessage("plugin-review.capability.get-plugin-config"),
	getUserSettings: kernelMessage("plugin-review.capability.get-user-settings"),
	listIntegrations: kernelMessage("plugin-review.capability.list-integrations"),
	invokeCapability: kernelMessage("plugin-review.capability.invoke-capability"),
	getPersistentValue: kernelMessage("plugin-review.capability.get-persistent-value"),
	getUserPreferences: kernelMessage("plugin-review.capability.get-user-preferences"),
	verifyManagedAssets: kernelMessage("plugin-review.capability.verify-managed-assets"),
	getOAuthAccessToken: kernelMessage("plugin-review.capability.get-oauth-access-token"),
	claimPersistentValue: kernelMessage("plugin-review.capability.claim-persistent-value"),
	getCurrentIntegration: kernelMessage("plugin-review.capability.get-current-integration"),
	invalidateOAuthAccessToken: kernelMessage(
		"plugin-review.capability.invalidate-oauth-access-token",
	),
};

const membershipJoins: Record<
	Extract<PluginAuthorityChange, { readonly kind: "membership-join" }>["join"],
	Message
> = {
	events: kernelMessage("plugin-review.membership-join.events"),
	"collection-add": kernelMessage("plugin-review.membership-join.collection-add"),
	"provider-import": kernelMessage("plugin-review.membership-join.provider-import"),
};

/** A site as people know it: its host, with the scheme only when it isn't HTTPS. */
const siteName = (origin: string) => {
	const url = new URL(origin);
	return url.protocol === "https:" ? url.host : `${url.protocol}//${url.host}`;
};

/** Registers a review's candidate and active-revision catalogs, which its text renders from. */
export const registerReviewCatalogs = (
	registry: CatalogRegistry,
	review: Pick<PluginActivationReview, "catalogs" | "baseCatalogs">,
) => {
	const withCandidate = Object.entries(review.catalogs).reduce(
		(current, [locale, catalog]) => registerCatalog(current, REVIEW_NAMESPACE, locale, catalog),
		registry,
	);
	return Object.entries(review.baseCatalogs).reduce(
		(current, [locale, catalog]) =>
			registerCatalog(current, REVIEW_BASE_NAMESPACE, locale, catalog),
		withCandidate,
	);
};

/**
 * Describes each change and data impact of a review as a row of text, rendered with `render`
 * from a registry that holds the review's catalogs. A plugin `pluginName` doesn't know is
 * another plugin.
 */
export const activationReviewRows = (text: {
	readonly render: (message: Message) => string;
	readonly list: (values: readonly string[]) => string;
	readonly pluginName: (reference: PluginPackageReference) => Message | undefined;
}) => {
	const { list, render } = text;
	const authored = (namespace: string, value: AuthoredSchemaText) =>
		render("namespace" in value ? value : stampNamespace(namespace, value));
	const candidate = (value: AuthoredSchemaText) => authored(REVIEW_NAMESPACE, value);
	const base = (value: ManifestText) => authored(REVIEW_BASE_NAMESPACE, value);
	const namedIn = (name: string, parent: string) =>
		render(kernelMessage("plugin-review.named-in", { name, parent }));
	const pluginName = (reference: PluginPackageReference) =>
		render(text.pluginName(reference) ?? kernelMessage("plugin-review.other-plugin"));

	const reactionTitle = Match.type<Reaction["target"]>().pipe(
		Match.discriminatorsExhaustive("resource")({
			entity: (target) => candidate(target.entity),
			signal: (target) => candidate(target.signal),
			dependency: (target) => pluginName(target.dependency),
			relationship: (target) => candidate(target.relationship),
			"provider-entity-import": (target) => candidate(target.entity),
			event: (target) => namedIn(candidate(target.event), candidate(target.entity)),
		}),
	);

	const reactionDetail = ({ stage, target }: Reaction) => {
		if (target.resource === "signal") {
			return render(kernelMessage("plugin-review.reaction-signal", { stage }));
		}
		if (target.resource === "provider-entity-import") {
			return render(kernelMessage("plugin-review.reaction-import", { stage }));
		}
		if (target.resource === "dependency") {
			return render(
				kernelMessage("plugin-review.reaction-dependency", {
					type: target.type,
					operation: target.operation,
				}),
			);
		}
		return render(kernelMessage("plugin-review.reaction", { stage, operation: target.operation }));
	};

	const oauthDetails = (sites: readonly string[], scopes: readonly string[]) => [
		...(sites.length === 0
			? []
			: [render(kernelMessage("plugin-review.oauth-sites", { sites: list(sites.map(siteName)) }))]),
		...(scopes.length === 0
			? []
			: [render(kernelMessage("plugin-review.oauth-scopes", { scopes: list(scopes) }))]),
	];

	const row = (title: string, ...details: readonly Message[]): ActivationReviewRow => ({
		title,
		details: details.map(render),
	});

	const typeRow = (title: string, type: "event" | "entity" | "relationship") =>
		row(title, kernelMessage("plugin-review.type", { type }));

	const change = Match.type<PluginAuthorityChange>().pipe(
		Match.discriminatorsExhaustive("kind")({
			"signal-type": ({ name }) => row(candidate(name)),
			"entity-type": ({ name }) => typeRow(candidate(name), "entity"),
			capability: ({ capability }) => row(render(capabilities[capability])),
			"relationship-type": ({ name }) => typeRow(candidate(name), "relationship"),
			provider: ({ name }) => row(candidate(name), kernelMessage("plugin-review.provider")),
			"membership-join": ({ join, target }) => row(candidate(target), membershipJoins[join]),
			schedule: ({ description }) => row(description, kernelMessage("plugin-review.schedule")),
			bootstrap: ({ description }) => row(description, kernelMessage("plugin-review.bootstrap")),
			"infrequent-schedule": () => row(render(kernelMessage("plugin-review.infrequent-schedule"))),
			"event-type": ({ name, entity }) =>
				typeRow(namedIn(candidate(name), candidate(entity)), "event"),
			"import-source": ({ name }) =>
				row(candidate(name), kernelMessage("plugin-review.import-source")),
			"signal-schedule": ({ signal }) =>
				row(candidate(signal), kernelMessage("plugin-review.signal-schedule")),
			integration: ({ lot, name }) =>
				row(candidate(name), kernelMessage("plugin-review.integration", { lot })),
			"plugin-export": ({ reference }) =>
				row(pluginName(reference), kernelMessage("plugin-review.plugin-export")),
			operation: ({ auth, title, reason }) =>
				row(title, kernelMessage("plugin-review.operation", { auth, reason })),
			reaction: (reaction) => ({
				details: [reactionDetail(reaction)],
				title: reactionTitle(reaction.target),
			}),
			"plugin-dependency": ({ reference }) =>
				row(pluginName(reference), kernelMessage("plugin-review.plugin-dependency")),
			"client-capability": ({ capability }) =>
				row(
					render(clientCapabilityLabels[capability]),
					kernelMessage("plugin-review.device-access"),
				),
			"membership-create": ({ entity, target }) =>
				row(
					namedIn(candidate(entity), candidate(target)),
					kernelMessage("plugin-review.membership-create"),
				),
			"oauth-access": ({ name, sites, scopes }) => ({
				title: candidate(name),
				details: [
					render(kernelMessage("plugin-review.oauth-access")),
					...oauthDetails(sites, scopes),
				],
			}),
			"oauth-provider": ({ name, sites, scopes }) => ({
				title: candidate(name),
				details: [
					render(kernelMessage("plugin-review.oauth-provider")),
					...oauthDetails(sites, scopes),
				],
			}),
			"entered-server": ({ source }) =>
				source.kind === "config"
					? row(
							render(kernelMessage("plugin-review.entered-servers")),
							kernelMessage("plugin-review.entered-servers-detail"),
						)
					: row(candidate(source.name), kernelMessage("plugin-review.entered-servers-for")),
			"fold-input": ({ subject }) =>
				"entity" in subject
					? row(
							candidate(subject.entity),
							kernelMessage("plugin-review.fold-input", { owner: "self" }),
						)
					: row(
							pluginName(subject.dependency),
							kernelMessage("plugin-review.fold-input", { owner: "dependency" }),
						),
			site: ({ origin }): ActivationReviewRow => {
				if (origin === ANY_HTTPS_ORIGIN) {
					return row(
						render(kernelMessage("plugin-review.site-any")),
						kernelMessage("plugin-review.site"),
					);
				}
				const site = siteName(origin);
				return row(
					site.includes("*.")
						? render(
								kernelMessage("plugin-review.site-subdomains", { site: site.replace("*.", "") }),
							)
						: site,
					kernelMessage("plugin-review.site"),
				);
			},
		}),
	);

	const impact = Match.type<PluginDataImpact>().pipe(
		Match.discriminatorsExhaustive("kind")({
			"links-removed": ({ name, count }) =>
				row(base(name), kernelMessage("plugin-review.impact.links-removed", { count })),
			"type-removed": ({ name, type, count }) =>
				row(base(name), kernelMessage("plugin-review.impact.type-removed", { type, count })),
			"references-cleared": ({ name, count }) =>
				row(base(name), kernelMessage("plugin-review.impact.references-cleared", { count })),
			"linked-events-removed": ({ name, count }) =>
				row(base(name), kernelMessage("plugin-review.impact.linked-events-removed", { count })),
			"collection-memberships-removed": ({ name, count }) =>
				row(
					base(name),
					kernelMessage("plugin-review.impact.collection-memberships-removed", { count }),
				),
			"settings-dropped": ({ count }) =>
				row(
					render(kernelMessage("plugin-review.impact.settings")),
					kernelMessage("plugin-review.impact.settings-dropped", { count }),
				),
			"values-removed": ({ name, type, count, property }) =>
				row(
					namedIn(authored(REVIEW_NAMESPACE, property), candidate(name)),
					kernelMessage("plugin-review.impact.values-removed", { type, count }),
				),
			"default-backfilled": ({ name, type, count, property }) =>
				row(
					namedIn(authored(REVIEW_NAMESPACE, property), candidate(name)),
					kernelMessage("plugin-review.impact.default-backfilled", { type, count }),
				),
			"property-removed": ({ name, type, count, property }) =>
				row(
					namedIn(authored(REVIEW_BASE_NAMESPACE, property), candidate(name)),
					kernelMessage("plugin-review.impact.property-removed", { type, count }),
				),
		}),
	);

	return { change, impact };
};
