import { pluginPath } from "@ryot-io/contract/modules/plugins/navigation";
import type { PluginPackageId } from "@ryot-io/contract/schema/brands";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, buttonClassName, Card, Dialog, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import {
	type GettingStartedCheck,
	gettingStartedRecipe,
} from "@ryot-io/ryotql-recipes/getting-started";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { MAX_DOCUMENT_QUERIES } from "@ryot-io/ryotql/paging";
import clsx from "clsx";
import { Array as Arr, Effect } from "effect";
import { type ReactNode, useEffect, useEffectEvent, useId, useRef, useState } from "react";

import { defineKernelQuery, type KernelOperationContext } from "#/host-services";
import { useTrackUsage } from "#/modules/analytics/usage";

import { dismissGettingStartedMutation, homeAccountQuery } from "./account-service";
import type { HomeAction } from "./add-shortcut";
import { type Arrangement, DailyActions, pluginActions } from "./daily-actions";
import { HomeLink } from "./home-link";

type CatalogStep = PluginClientCatalog[number]["gettingStarted"][number] & {
	readonly key: string;
	readonly plugin: PluginClientCatalog[number];
};

const IMPORT = "import";

type Row = {
	readonly key: string;
	readonly done: boolean;
	readonly title: Message;
	readonly action: Message;
	/** Where the step's button leads, or `null` while there is nothing to open yet. */
	readonly target: null | { readonly href: string } | { readonly trackersOf: PluginPackageId };
};

const catalogSteps = (catalog: PluginClientCatalog): readonly CatalogStep[] =>
	catalog
		.filter(({ health, isHidden }) => health === "ready" && !isHidden)
		.flatMap((plugin) =>
			plugin.gettingStarted.map((step) => ({
				...step,
				plugin,
				key: `${plugin.pluginId}:${step.slug}`,
			})),
		)
		.sort((left, right) => left.sortOrder - right.sortOrder);

/** Whether an enabled plugin has first steps, which replace the plain welcome on an empty Home. */
export const offersSteps = (catalog: PluginClientCatalog) => catalogSteps(catalog).length > 0;

const checksFor = (steps: readonly CatalogStep[]): readonly GettingStartedCheck[] => [
	...steps.map(({ key, plugin, completedBy }) => ({
		key,
		completedBy: { ...completedBy, pluginId: plugin.pluginId },
	})),
	{ key: IMPORT, completedBy: { kind: "import" } },
];

const progressQuery = defineKernelQuery(
	({ input, client }: KernelOperationContext<readonly CatalogStep[]>) =>
		input.length === 0
			? Effect.succeed(null)
			: Effect.forEach(
					Arr.chunksOf(checksFor(input), MAX_DOCUMENT_QUERIES),
					(checks) => client.data.query(gettingStartedRecipe(checks), {}),
					{ concurrency: "unbounded" },
				).pipe(Effect.map((items) => new Map(items.flatMap((entries) => [...entries])))),
	{ cancelOnUnmount: true },
);

const targetOf = (step: CatalogStep, items: ReadonlyMap<string, null | string>): Row["target"] => {
	const { opens, plugin } = step;
	if (opens.kind === "trackers") {
		return { trackersOf: plugin.packageId };
	}
	if (opens.kind === "route") {
		return { href: pluginPath(plugin.packageId, opens.path) };
	}
	const item = items.get(`${plugin.pluginId}:${opens.step}`);
	if (typeof item !== "string") {
		return null;
	}
	const search = new URLSearchParams(opens.search).toString();
	return { href: `/e/${item}${search === "" ? "" : `?${search}`}` };
};

const rowsFor = (
	steps: readonly CatalogStep[],
	items: ReadonlyMap<string, null | string>,
): readonly Row[] => {
	return [
		...steps.map((step) => ({
			key: step.key,
			title: step.title,
			action: step.action,
			target: targetOf(step, items),
			done: typeof items.get(step.key) === "string",
		})),
		{
			key: IMPORT,
			target: { href: "/settings/import-data" },
			done: typeof items.get(IMPORT) === "string",
			title: kernelMessage("client.home.start.import"),
			action: kernelMessage("client.home.start.import.action"),
		},
	];
};

export function FinishedSteps() {
	const { end } = useEndGettingStarted();
	const started = useRef(false);
	const finish = useEffectEvent(() => {
		if (!started.current) {
			started.current = true;
			end("first-steps-finished");
		}
	});
	useEffect(() => finish(), []);
	return null;
}

/** The steps left on Home, or none once the person finished or dismissed them. */
export function useGettingStarted(catalog: PluginClientCatalog) {
	const account = useRyotQuery(homeAccountQuery);
	const steps = account.data?.gettingStartedDismissed === false ? catalogSteps(catalog) : [];
	const progress = useRyotQuery(progressQuery, steps);
	const rows = steps.length > 0 && progress.data ? rowsFor(steps, progress.data) : [];
	const finished = rows.length > 0 && rows.every(({ done }) => done);
	return {
		finished,
		rows: finished ? [] : rows,
		isPending: account.isPending || progress.isPending,
	};
}

export function GettingStarted(props: {
	readonly rows: readonly Row[];
	readonly arrangement: Arrangement;
	readonly numeric: readonly HomeAction[];
}) {
	const t = useT();
	const headingId = useId();
	const dismiss = useEndGettingStarted();
	const [trackersOf, setTrackersOf] = useState<null | {
		readonly title: Message;
		readonly packageId: PluginPackageId;
	}>(null);
	const next = props.rows.find(({ done, target }) => !done && target !== null);
	const control = ({ key, done, title, action, target }: Row): ReactNode => {
		if (done || target === null) {
			return null;
		}
		const variant = key === next?.key ? "primary" : "secondary";
		return "href" in target ? (
			<HomeLink href={target.href} className={buttonClassName(variant, "sm")}>
				{t(action)}
			</HomeLink>
		) : (
			<Button
				size="sm"
				variant={variant}
				onClick={() => setTrackersOf({ title, packageId: target.trackersOf })}
			>
				{t(action)}
			</Button>
		);
	};
	return (
		<Card role="region" className="grid gap-2" aria-labelledby={headingId}>
			<div className="flex items-center justify-between gap-3">
				<h2 id={headingId} className="text-heading font-semibold text-text">
					{t(kernelMessage("client.home.start.title"))}
				</h2>
				<Button
					size="sm"
					variant="ghost"
					loading={dismiss.isPending}
					onClick={() => dismiss.end("first-steps-dismissed")}
				>
					{t(kernelMessage("client.home.start.dismiss"))}
				</Button>
			</div>
			{dismiss.error === null ? null : (
				<StatusMessage tone="error">
					{t(kernelMessage("client.home.start.dismiss-failed"))}
				</StatusMessage>
			)}
			<ol>
				{props.rows.map((row) => (
					<li key={row.key} className="flex min-h-12 items-center gap-3 py-1">
						<AppIcon
							name={row.done ? "circle-check" : "circle"}
							className={clsx("shrink-0", row.done ? "text-brand-text" : "text-text-muted")}
						/>
						<span
							className={clsx(
								"min-w-0 flex-1 text-body",
								row.done ? "text-text-muted" : "font-medium text-text",
							)}
						>
							{t(row.title)}
							{row.done ? (
								<span className="sr-only"> {t(kernelMessage("client.home.start.done"))}</span>
							) : null}
						</span>
						{control(row)}
					</li>
				))}
			</ol>
			{trackersOf === null ? null : (
				<Dialog
					title={t(trackersOf.title)}
					onClose={() => setTrackersOf(null)}
					closeLabel={t(kernelMessage("common.action.close"))}
				>
					<DailyActions
						numeric={props.numeric}
						actions={pluginActions(props.arrangement, trackersOf.packageId)}
					/>
				</Dialog>
			)}
		</Card>
	);
}

/** Puts the first steps away for good, once the person finished them or no longer wants them. */
function useEndGettingStarted() {
	const trackUsage = useTrackUsage();
	const dismiss = useRyotMutation(dismissGettingStartedMutation);
	const end = (action: "first-steps-finished" | "first-steps-dismissed") =>
		void Effect.runPromise(
			dismiss.mutateEffect(undefined).pipe(
				Effect.tap(() => Effect.sync(() => trackUsage({ action }))),
				Effect.ignore,
			),
		);
	return { end, error: dismiss.error, isPending: dismiss.isPending };
}
