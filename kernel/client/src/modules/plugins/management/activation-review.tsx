import type {
	PluginAuthorityChange,
	PluginDataImpact,
} from "@ryot-io/contract/modules/plugins/authority";
import type {
	AuthoredSchemaText,
	ManifestText,
} from "@ryot-io/contract/modules/plugins/manifest-text";
import type { PluginPackageReference } from "@ryot-io/contract/modules/plugins/references";
import type { PluginActivationReview } from "@ryot-io/contract/modules/plugins/schemas";
import type { SandboxHostCapability } from "@ryot-io/contract/modules/scripts/wire";
import { registerCatalog } from "@ryot-io/i18n/catalog";
import { type Message, stampNamespace } from "@ryot-io/i18n/message";
import { I18nProvider, useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Row, RowGroup } from "@ryot-io/plugin-ui-sdk";
import { Match } from "effect";
import { type ReactNode, useMemo } from "react";

import { useI18nSnapshot } from "#/modules/i18n/provider";
import type { ManagedPluginInstallation } from "#/modules/plugins/management/service";

/** The namespace a review's candidate manifest text renders under. */
export const REVIEW_NAMESPACE = "plugin-activation-review";

const REVIEW_BASE_NAMESPACE = "plugin-activation-review-base";

type Reaction = Extract<PluginAuthorityChange, { readonly kind: "reaction" }>;

type ReviewRow = { readonly title: string; readonly details: readonly string[] };

const capabilities: Record<SandboxHostCapability, Message> = {
	log: kernelMessage("client.plugins.review.capability.log"),
	span: kernelMessage("client.plugins.review.capability.span"),
	scratch: kernelMessage("client.plugins.review.capability.scratch"),
	httpCall: kernelMessage("client.plugins.review.capability.http-call"),
	executeRyotql: kernelMessage("client.plugins.review.capability.execute-ryotql"),
	"artifact-read": kernelMessage("client.plugins.review.capability.artifact-read"),
	getCachedValue: kernelMessage("client.plugins.review.capability.get-cached-value"),
	setCachedValue: kernelMessage("client.plugins.review.capability.set-cached-value"),
	getEntitlements: kernelMessage("client.plugins.review.capability.get-entitlements"),
	getPluginConfig: kernelMessage("client.plugins.review.capability.get-plugin-config"),
	getUserSettings: kernelMessage("client.plugins.review.capability.get-user-settings"),
	listIntegrations: kernelMessage("client.plugins.review.capability.list-integrations"),
	invokeCapability: kernelMessage("client.plugins.review.capability.invoke-capability"),
	getPersistentValue: kernelMessage("client.plugins.review.capability.get-persistent-value"),
	getUserPreferences: kernelMessage("client.plugins.review.capability.get-user-preferences"),
	verifyManagedAssets: kernelMessage("client.plugins.review.capability.verify-managed-assets"),
	getOAuthAccessToken: kernelMessage("client.plugins.review.capability.get-oauth-access-token"),
	claimPersistentValue: kernelMessage("client.plugins.review.capability.claim-persistent-value"),
	getCurrentIntegration: kernelMessage("client.plugins.review.capability.get-current-integration"),
	invalidateOAuthAccessToken: kernelMessage(
		"client.plugins.review.capability.invalidate-oauth-access-token",
	),
};

const collectionEvents: Record<
	Extract<Reaction["target"], { readonly resource: "collection-event" }>["event"],
	Message
> = {
	review: kernelMessage("client.plugins.review.collection-event.review"),
	"add-entity-to-collection": kernelMessage("client.plugins.review.collection-event.add"),
	"remove-entity-from-collection": kernelMessage("client.plugins.review.collection-event.remove"),
};

const membershipJoins: Record<
	Extract<PluginAuthorityChange, { readonly kind: "membership-join" }>["join"],
	Message
> = {
	events: kernelMessage("client.plugins.review.membership-join.events"),
	"collection-add": kernelMessage("client.plugins.review.membership-join.collection-add"),
	"provider-import": kernelMessage("client.plugins.review.membership-join.provider-import"),
};

const keyed = (row: ReviewRow, source: unknown) => ({ ...row, key: JSON.stringify(source) });

/** A site as people know it: its host, with the scheme only when it isn't HTTPS. */
const siteName = (origin: string) => {
	const url = new URL(origin);
	return url.protocol === "https:" ? url.host : `${url.protocol}//${url.host}`;
};

/** Registers a review's candidate and active-revision catalogs for its text. */
export function ReviewI18n(props: {
	readonly children: ReactNode;
	readonly review: Pick<PluginActivationReview, "catalogs" | "baseCatalogs">;
}) {
	const { locale, registry } = useI18nSnapshot();
	const { catalogs, baseCatalogs } = props.review;
	const reviewRegistry = useMemo(() => {
		const withCandidate = Object.entries(catalogs).reduce(
			(current, [catalogLocale, catalog]) =>
				registerCatalog(current, REVIEW_NAMESPACE, catalogLocale, catalog),
			registry,
		);
		return Object.entries(baseCatalogs).reduce(
			(current, [catalogLocale, catalog]) =>
				registerCatalog(current, REVIEW_BASE_NAMESPACE, catalogLocale, catalog),
			withCandidate,
		);
	}, [baseCatalogs, catalogs, registry]);
	return (
		<I18nProvider locale={locale} registry={reviewRegistry}>
			{props.children}
		</I18nProvider>
	);
}

/** Lists what activating a revision lets it do and the stored data it changes. */
export function ActivationReview(props: {
	readonly isUpdate: boolean;
	readonly review: PluginActivationReview;
	readonly installations: readonly ManagedPluginInstallation[];
}) {
	const t = useT();
	const formatters = useFormatters();
	const list = (values: readonly string[]) => formatters.list().format(values);
	const text = (namespace: string, value: AuthoredSchemaText) =>
		t("namespace" in value ? value : stampNamespace(namespace, value));
	const candidate = (value: ManifestText) => text(REVIEW_NAMESPACE, value);
	const namedIn = (name: string, parent: string) =>
		t(kernelMessage("client.plugins.review.named-in", { name, parent }));
	const pluginName = (reference: PluginPackageReference) => {
		const installation = props.installations.find(
			({ scope, packageId }) => scope === reference.scope && packageId === reference.packageId,
		);
		return t(installation?.name ?? kernelMessage("client.plugins.review.other-plugin"));
	};

	const reactionTitle = Match.type<Reaction["target"]>().pipe(
		Match.discriminatorsExhaustive("resource")({
			entity: (target) => candidate(target.entity),
			signal: (target) => candidate(target.signal),
			relationship: (target) => candidate(target.relationship),
			"provider-entity-import": (target) => candidate(target.entity),
			"collection-event": (target) => t(collectionEvents[target.event]),
			event: (target) => namedIn(candidate(target.event), candidate(target.entity)),
		}),
	);

	const reactionDetail = ({ stage, target }: Reaction) => {
		if (target.resource === "signal") {
			return t(kernelMessage("client.plugins.review.reaction-signal", { stage }));
		}
		if (target.resource === "provider-entity-import") {
			return t(kernelMessage("client.plugins.review.reaction-import", { stage }));
		}
		return t(
			kernelMessage("client.plugins.review.reaction", { stage, operation: target.operation }),
		);
	};

	const oauthDetails = (sites: readonly string[], scopes: readonly string[]) => [
		...(sites.length === 0
			? []
			: [
					t(
						kernelMessage("client.plugins.review.oauth-sites", {
							sites: list(sites.map(siteName)),
						}),
					),
				]),
		...(scopes.length === 0
			? []
			: [t(kernelMessage("client.plugins.review.oauth-scopes", { scopes: list(scopes) }))]),
	];

	const row = (title: string, ...details: readonly Message[]): ReviewRow => ({
		title,
		details: details.map((detail) => t(detail)),
	});

	const typeRow = (title: string, type: "event" | "entity" | "relationship") =>
		row(title, kernelMessage("client.plugins.review.type", { type }));

	const changeRow = Match.type<PluginAuthorityChange>().pipe(
		Match.discriminatorsExhaustive("kind")({
			"signal-type": ({ name }) => row(candidate(name)),
			"entity-type": ({ name }) => typeRow(candidate(name), "entity"),
			capability: ({ capability }) => row(t(capabilities[capability])),
			"relationship-type": ({ name }) => typeRow(candidate(name), "relationship"),
			"membership-join": ({ join, target }) => row(candidate(target), membershipJoins[join]),
			provider: ({ name }) => row(candidate(name), kernelMessage("client.plugins.review.provider")),
			"infrequent-schedule": () =>
				row(t(kernelMessage("client.plugins.review.infrequent-schedule"))),
			schedule: ({ description }) =>
				row(description, kernelMessage("client.plugins.review.schedule")),
			"event-type": ({ name, entity }) =>
				typeRow(namedIn(candidate(name), candidate(entity)), "event"),
			bootstrap: ({ description }) =>
				row(description, kernelMessage("client.plugins.review.bootstrap")),
			"import-source": ({ name }) =>
				row(candidate(name), kernelMessage("client.plugins.review.import-source")),
			reaction: (reaction) => ({
				details: [reactionDetail(reaction)],
				title: reactionTitle(reaction.target),
			}),
			"signal-schedule": ({ signal }) =>
				row(candidate(signal), kernelMessage("client.plugins.review.signal-schedule")),
			integration: ({ lot, name }) =>
				row(candidate(name), kernelMessage("client.plugins.review.integration", { lot })),
			"plugin-export": ({ reference }) =>
				row(pluginName(reference), kernelMessage("client.plugins.review.plugin-export")),
			operation: ({ auth, title, reason }) =>
				row(title, kernelMessage("client.plugins.review.operation", { auth, reason })),
			"plugin-dependency": ({ reference }) =>
				row(pluginName(reference), kernelMessage("client.plugins.review.plugin-dependency")),
			"fold-input": ({ event, subject }) =>
				row(
					namedIn(candidate(event), candidate(subject)),
					kernelMessage("client.plugins.review.fold-input"),
				),
			"membership-create": ({ entity, target }) =>
				row(
					namedIn(candidate(entity), candidate(target)),
					kernelMessage("client.plugins.review.membership-create"),
				),
			"oauth-access": ({ name, sites, scopes }) => ({
				title: candidate(name),
				details: [
					t(kernelMessage("client.plugins.review.oauth-access")),
					...oauthDetails(sites, scopes),
				],
			}),
			"oauth-provider": ({ name, sites, scopes }) => ({
				title: candidate(name),
				details: [
					t(kernelMessage("client.plugins.review.oauth-provider")),
					...oauthDetails(sites, scopes),
				],
			}),
			"entered-server": ({ source }) =>
				source.kind === "config"
					? row(
							t(kernelMessage("client.plugins.review.entered-servers")),
							kernelMessage("client.plugins.review.entered-servers-detail"),
						)
					: row(candidate(source.name), kernelMessage("client.plugins.review.entered-servers-for")),
			site: ({ origin }): ReviewRow => {
				const site = siteName(origin);
				return row(
					site.includes("*.")
						? t(
								kernelMessage("client.plugins.review.site-subdomains", {
									site: site.replace("*.", ""),
								}),
							)
						: site,
					kernelMessage("client.plugins.review.site"),
				);
			},
		}),
	);

	const impactRow = Match.type<PluginDataImpact>().pipe(
		Match.discriminatorsExhaustive("kind")({
			"links-removed": ({ name, count }) =>
				row(
					text(REVIEW_BASE_NAMESPACE, name),
					kernelMessage("client.plugins.review.impact.links-removed", { count }),
				),
			"type-removed": ({ name, type, count }) =>
				row(
					text(REVIEW_BASE_NAMESPACE, name),
					kernelMessage("client.plugins.review.impact.type-removed", { type, count }),
				),
			"references-cleared": ({ name, count }) =>
				row(
					text(REVIEW_BASE_NAMESPACE, name),
					kernelMessage("client.plugins.review.impact.references-cleared", { count }),
				),
			"linked-events-removed": ({ name, count }) =>
				row(
					text(REVIEW_BASE_NAMESPACE, name),
					kernelMessage("client.plugins.review.impact.linked-events-removed", { count }),
				),
			"settings-dropped": ({ count }) =>
				row(
					t(kernelMessage("client.plugins.review.impact.settings")),
					kernelMessage("client.plugins.review.impact.settings-dropped", { count }),
				),
			"collection-memberships-removed": ({ name, count }) =>
				row(
					text(REVIEW_BASE_NAMESPACE, name),
					kernelMessage("client.plugins.review.impact.collection-memberships-removed", { count }),
				),
			"values-removed": ({ name, type, count, property }) =>
				row(
					namedIn(text(REVIEW_NAMESPACE, property), candidate(name)),
					kernelMessage("client.plugins.review.impact.values-removed", { type, count }),
				),
			"default-backfilled": ({ name, type, count, property }) =>
				row(
					namedIn(text(REVIEW_NAMESPACE, property), candidate(name)),
					kernelMessage("client.plugins.review.impact.default-backfilled", { type, count }),
				),
			"property-removed": ({ name, type, count, property }) =>
				row(
					namedIn(text(REVIEW_BASE_NAMESPACE, property), candidate(name)),
					kernelMessage("client.plugins.review.impact.property-removed", { type, count }),
				),
		}),
	);

	const { impact, changes } = props.review;
	return (
		<div className="flex flex-col gap-4">
			{impact.length === 0 ? null : (
				<ReviewSection
					title={t(kernelMessage("client.plugins.review.impact"))}
					rows={impact.map((entry) => keyed(impactRow(entry), entry))}
				/>
			)}
			{props.isUpdate && changes.length === 0 && impact.length === 0 ? (
				<p className="text-body text-text-muted">
					{t(kernelMessage("client.plugins.review.empty"))}
				</p>
			) : null}
			{changes.length === 0 ? null : (
				<ReviewSection
					rows={changes.map((change) => keyed(changeRow(change), change))}
					title={t(
						props.isUpdate
							? kernelMessage("client.plugins.review.changes-update")
							: kernelMessage("client.plugins.review.changes"),
					)}
				/>
			)}
		</div>
	);
}

function ReviewSection(props: {
	readonly title: string;
	readonly rows: readonly (ReviewRow & { readonly key: string })[];
}) {
	return (
		<section className="flex flex-col gap-2">
			<h3 className="text-label font-semibold text-text-muted">{props.title}</h3>
			<RowGroup role="list">
				{props.rows.map((row) => (
					<div key={row.key} role="listitem">
						<Row
							title={row.title}
							description={
								row.details.length === 0
									? undefined
									: row.details.map((detail) => <p key={detail}>{detail}</p>)
							}
						/>
					</div>
				))}
			</RowGroup>
		</section>
	);
}
