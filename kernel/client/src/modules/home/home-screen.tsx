import type { Journal } from "@ryot-io/contract/modules/applications/history";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Skeleton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import clsx from "clsx";
import type { ReactNode } from "react";

import { readAppId } from "#/api/application-id";
import { UsageNotice } from "#/modules/analytics/notice";
import { UsagePlaceContext } from "#/modules/analytics/place";
import { arrangementQuery } from "#/modules/applications/service";
import { PausedIntegrationsNotice } from "#/modules/integrations/paused-notice";
import { UpgradeNotice } from "#/modules/upgrade-report/notice";

import { dailyActions, pinnedActions } from "./daily-actions";
import { FinishedSteps, GettingStarted, offersSteps, useGettingStarted } from "./getting-started";
import { hasActivity, RecentMoments, Week } from "./journal";
import { journalQuery } from "./journal-service";
import { Composer } from "./note";
import { PinnedActions } from "./pinned-actions";
import { useHomeProfile } from "./profile";
import { HomeSectionsSkeleton } from "./sections-skeleton";
import { homeQuery } from "./service";
import { ShortcutList } from "./shortcut-list";
import { PhotoStart, SessionStart } from "./start";
import { TimeZoneNotice } from "./time-zone-notice";
import { GetStarted } from "./welcome";

type JournalState = {
	readonly pending: boolean;
	readonly retry: () => void;
	readonly data: Journal | undefined;
};

type HomeProps = {
	readonly compact: boolean;
	readonly readOnly: boolean;
	readonly sections: ReactNode;
	readonly addingShortcut: boolean;
	readonly catalog: PluginClientCatalog;
	readonly onAddingShortcutChange: (adding: boolean) => void;
};

export function HomeScreen(props: HomeProps) {
	const { id, start, readOnly, isPending, isPersonal } = useHomeProfile(props.readOnly);
	const arrangement = useRyotQuery(arrangementQuery);
	if (isPending) {
		// An app of the person's own can open on another start page, so only Personal shows its layout.
		return readAppId() === null ? <HomeLoading /> : null;
	}
	if (id !== undefined && start === "session") {
		return (
			<SessionStart
				appId={id}
				readOnly={readOnly}
				compact={props.compact}
				reload={arrangement.refetch}
				arrangement={arrangement.data}
			/>
		);
	}
	if (start === "photos") {
		return <PhotoStart readOnly={readOnly} arrangement={arrangement.data} />;
	}
	const Screen = isPersonal ? PersonalHome : Home;
	return <Screen {...props} readOnly={readOnly} />;
}

function PersonalHome(props: HomeProps) {
	const journal = useRyotQuery(journalQuery, undefined);
	return (
		<Home
			{...props}
			journal={{ data: journal.data, retry: journal.refetch, pending: journal.isPending }}
		/>
	);
}

const homeClassName = "@container grid w-full min-w-0 grid-cols-1 gap-6";
/** In one column, pages someone pinned come first and the sections come before everything else. */
const columnsClassName =
	"grid min-w-0 grid-cols-1 items-start gap-6 @4xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] @4xl:grid-rows-[auto_auto_1fr] @4xl:gap-x-8";
const sectionsClassName = "min-w-0 @4xl:col-start-1 @4xl:row-span-3 @4xl:row-start-1";

function HomeLoading() {
	return (
		<div className={homeClassName}>
			<div className={columnsClassName}>
				<div className={sectionsClassName}>
					<HomeSectionsSkeleton />
				</div>
				<AsideLoading />
			</div>
		</div>
	);
}

function AsideLoading() {
	const t = useT();
	return (
		<div
			role="status"
			aria-label={t(kernelMessage("client.home.loading"))}
			className="grid min-w-0 gap-6 @4xl:col-start-2 @4xl:row-start-1"
		>
			<Skeleton className="h-44 rounded-xl" />
			<div className="grid gap-3">
				<Skeleton className="h-5 w-24 rounded-md" />
				<Skeleton className="h-24 rounded-lg" />
			</div>
			<div className="grid gap-3">
				<Skeleton className="h-5 w-24 rounded-md" />
				<Skeleton className="h-16 rounded-lg" />
			</div>
		</div>
	);
}

function Home(props: HomeProps & { readonly journal?: JournalState }) {
	const t = useT();
	const arrangement = useRyotQuery(arrangementQuery);
	const home = useRyotQuery(homeQuery);
	const steps = useGettingStarted(props.catalog);
	const data = arrangement.data;
	const undecided = steps.isPending || (steps.rows.length > 0 && props.journal?.pending === true);
	const notices =
		props.journal === undefined || props.readOnly ? null : (
			<>
				<TimeZoneNotice />
				<PausedIntegrationsNotice />
				<UsageNotice />
				{steps.finished ? <FinishedSteps /> : null}
			</>
		);
	if (
		arrangement.isPending ||
		home.isPending ||
		steps.isPending ||
		props.journal?.pending === true
	) {
		return (
			<div className={homeClassName}>
				{notices}
				<div key="columns" className={columnsClassName}>
					<div key="sections" className={sectionsClassName}>
						{undecided ? <HomeSectionsSkeleton /> : props.sections}
					</div>
					<AsideLoading />
				</div>
			</div>
		);
	}
	const journal = props.journal?.data;
	const actions = data === undefined ? [] : dailyActions(data);
	const pins = data === undefined ? [] : pinnedActions(data);
	const numeric = props.readOnly ? [] : (home.data?.actions ?? []);
	const empty = journal !== undefined && !hasActivity(journal);
	const welcoming = empty && !offersSteps(props.catalog);
	const starting = journal !== undefined && !props.readOnly && steps.rows.length > 0;
	/** Sections have nothing to show anyone who has yet to do a first thing. */
	const untouched = starting && empty && !steps.rows.some(({ done }) => done);
	let quick: ReactNode = null;
	if (data === undefined) {
		quick = (
			<StatusMessage
				tone="error"
				action={{
					onClick: arrangement.refetch,
					label: t(kernelMessage("common.action.try-again")),
				}}
			>
				{t(kernelMessage("client.home.pages.load-failed"))}
			</StatusMessage>
		);
	} else if (!welcoming && pins.length > 0) {
		quick = (
			<PinnedActions
				pins={pins}
				numeric={numeric}
				arrangement={data}
				readOnly={props.readOnly}
				reload={arrangement.refetch}
			/>
		);
	}
	const tools = (
		<div className="grid min-w-0 gap-6 empty:hidden @4xl:col-start-2 @4xl:row-start-2">
			<UsagePlaceContext value="pinned">
				{quick}
				<ShortcutList
					readOnly={props.readOnly}
					adding={props.addingShortcut}
					onAddingChange={props.onAddingShortcutChange}
				/>
			</UsagePlaceContext>
		</div>
	);
	return (
		<div className={homeClassName}>
			{notices}
			<UsagePlaceContext value="first-steps">
				{starting && data !== undefined ? (
					<GettingStarted rows={steps.rows} numeric={numeric} arrangement={data} />
				) : null}
				{welcoming ? (
					<GetStarted actions={actions} numeric={numeric} readOnly={props.readOnly} />
				) : null}
			</UsagePlaceContext>
			<div key="columns" className={columnsClassName}>
				{pins.length > 0 ? tools : null}
				{untouched ? null : (
					<div key="sections" className={sectionsClassName}>
						{props.sections}
					</div>
				)}
				{pins.length > 0 ? null : tools}
				{journal !== undefined && !props.readOnly ? (
					<div
						className={clsx(
							"min-w-0 @4xl:row-start-1",
							untouched ? "@4xl:col-span-2" : "@4xl:col-start-2",
						)}
					>
						<Composer />
					</div>
				) : null}
				<aside className="grid min-w-0 content-start gap-6 @4xl:col-start-2 @4xl:row-start-3">
					{journal?.days ? <Week days={journal.days} totals={journal.totals ?? []} /> : null}
					{journal?.recent.length ? <RecentMoments rows={journal.recent} /> : null}
					{props.journal !== undefined && journal === undefined ? (
						<StatusMessage
							tone="error"
							action={{
								onClick: props.journal.retry,
								label: t(kernelMessage("common.action.try-again")),
							}}
						>
							{t(kernelMessage("client.home.journal.load-failed"))}
						</StatusMessage>
					) : null}
				</aside>
			</div>
			<UpgradeNotice />
		</div>
	);
}
