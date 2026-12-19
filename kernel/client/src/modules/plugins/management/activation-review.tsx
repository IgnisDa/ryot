import {
	type ActivationReviewRow,
	activationReviewRows,
	registerReviewCatalogs,
	REVIEW_NAMESPACE,
} from "@ryot-io/contract/modules/plugins/activation-review";
import type { PluginActivationReview } from "@ryot-io/contract/modules/plugins/schemas";
import { stampNamespace } from "@ryot-io/i18n/message";
import { I18nProvider, useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Row, RowGroup } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { type ReactNode, useMemo } from "react";

import { useI18nSnapshot } from "#/modules/i18n/provider";
import type { ManagedPluginInstallation } from "#/modules/plugins/management/service";

const keyed = (row: ActivationReviewRow, source: unknown) => ({
	...row,
	key: JSON.stringify(source),
});

/** Registers a review's candidate and active-revision catalogs for its text. */
export function ReviewI18n(props: {
	readonly children: ReactNode;
	readonly review: Pick<PluginActivationReview, "catalogs" | "baseCatalogs">;
}) {
	const { locale, registry } = useI18nSnapshot();
	const { catalogs, baseCatalogs } = props.review;
	const reviewRegistry = useMemo(
		() => registerReviewCatalogs(registry, { catalogs, baseCatalogs }),
		[baseCatalogs, catalogs, registry],
	);
	return (
		<I18nProvider locale={locale} registry={reviewRegistry}>
			{props.children}
		</I18nProvider>
	);
}

/** The reviewed plugin's icon, name and version, from `installedVersion` when it updates one. */
export function ReviewedPlugin(props: {
	readonly installedVersion: string | undefined;
	readonly metadata: PluginActivationReview["metadata"];
}) {
	const t = useT();
	const { metadata } = props;
	return (
		<div className="flex items-center gap-3">
			<AppIcon size="lg" name={metadata.icon} className="shrink-0 text-text-muted" />
			<span className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="truncate text-body font-medium text-text">
					{t(stampNamespace(REVIEW_NAMESPACE, metadata.name))}
				</span>
				<span className="truncate text-label text-text-muted">
					{t(
						props.installedVersion === undefined
							? kernelMessage("client.plugins.version", { version: metadata.version })
							: kernelMessage("client.plugins.version-change", {
									to: metadata.version,
									from: props.installedVersion,
								}),
					)}
				</span>
			</span>
		</div>
	);
}

/**
 * Lists what activating a revision lets it do and the stored data it changes, naming referenced
 * plugins from `installations`, below how many parts of a draft build its agent didn't try. A review
 * with an active version updates that revision. An `inset` review sits inside a card, so its rows
 * are divided rather than grouped in a box of their own.
 */
export function ActivationReview(props: {
	readonly inset?: true;
	readonly review: PluginActivationReview;
	readonly installations: readonly Pick<
		ManagedPluginInstallation,
		"name" | "scope" | "packageId"
	>[];
}) {
	const t = useT();
	const formatters = useFormatters();
	const rows = activationReviewRows({
		render: t,
		list: (values) => formatters.list().format(values),
		pluginName: (reference) =>
			props.installations.find(
				({ scope, packageId }) => scope === reference.scope && packageId === reference.packageId,
			)?.name,
	});

	const { impact, changes, untried } = props.review;
	const isUpdate = props.review.activeVersion !== undefined;
	return (
		<div className="flex flex-col gap-4">
			{untried === undefined ? null : (
				<p className="text-body text-warning">
					{t(kernelMessage("plugin-review.untried", { count: untried }))}
				</p>
			)}
			{impact.length === 0 ? null : (
				<ReviewSection
					inset={props.inset}
					title={t(kernelMessage("plugin-review.impact"))}
					rows={impact.map((entry) => keyed(rows.impact(entry), entry))}
				/>
			)}
			{isUpdate && changes.length === 0 && impact.length === 0 ? (
				<p className="text-body text-text-muted">{t(kernelMessage("plugin-review.empty"))}</p>
			) : null}
			{changes.length === 0 ? null : (
				<ReviewSection
					inset={props.inset}
					rows={changes.map((change) => keyed(rows.change(change), change))}
					title={t(
						isUpdate
							? kernelMessage("plugin-review.changes-update")
							: kernelMessage("plugin-review.changes"),
					)}
				/>
			)}
		</div>
	);
}

function ReviewSection(props: {
	readonly title: string;
	readonly inset: true | undefined;
	readonly rows: readonly (ActivationReviewRow & { readonly key: string })[];
}) {
	const items = props.rows.map((row) => (
		<div key={row.key} role="listitem" className={props.inset && "px-4"}>
			<Row
				title={row.title}
				description={
					row.details.length === 0
						? undefined
						: row.details.map((detail) => <p key={detail}>{detail}</p>)
				}
			/>
		</div>
	));
	return (
		<section className="flex flex-col gap-2">
			<h3 className="text-label font-semibold text-text-muted">{props.title}</h3>
			{props.inset ? (
				<div role="list" className="-mx-4 divide-y divide-border border-y border-border">
					{items}
				</div>
			) : (
				<RowGroup role="list">{items}</RowGroup>
			)}
		</section>
	);
}
