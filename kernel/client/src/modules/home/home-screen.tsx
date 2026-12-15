import type { Journal } from "@ryot-io/contract/modules/applications/history";
import type { AppProfile } from "@ryot-io/contract/modules/applications/profiles";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, Dialog, Skeleton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { type ReactNode, useId, useState } from "react";

import { readAppId } from "#/api/application-id";
import { directoryQuery } from "#/modules/applications/profiles";
import { arrangementQuery } from "#/modules/applications/service";
import { QuestionResults } from "#/modules/questions/results";
import { UpgradeNotice } from "#/modules/upgrade-report/notice";

import { DailyActions, dailyActions, pinnedActions } from "./daily-actions";
import { hasActivity, RecentMoments, Week } from "./journal";
import { journalQuery } from "./journal-service";
import { UndoLatestChange } from "./latest-change";
import { Composer } from "./note";
import { PinnedActions } from "./pinned-actions";
import { homeQuery } from "./service";
import { ShortcutList } from "./shortcut-list";
import { PhotoStart, SessionStart } from "./start";
import { GetStarted } from "./welcome";

type HomeProps = {
	readonly compact: boolean;
	readonly readOnly: boolean;
	readonly sections: ReactNode;
};

const profileOf = (apps: readonly AppProfile[], id: null | string) =>
	apps.find((app) => (id === null ? app.isDefault : app.id === id)) ?? null;

type JournalState = { readonly retry: () => void; readonly data: Journal | undefined };

export function HomeScreen(props: HomeProps) {
	const directory = useRyotQuery(directoryQuery);
	const arrangement = useRyotQuery(arrangementQuery);
	if (directory.isPending) {
		return null;
	}
	const profile = profileOf(directory.data?.apps ?? [], readAppId());
	const readOnly = props.readOnly || profile?.readOnly === true;
	const rule = profile?.rule ? <AppRule rule={profile.rule} /> : null;
	const undo =
		profile?.templateSource === undefined ? null : <UndoLatestChange readOnly={readOnly} />;
	if (profile?.start === "session") {
		return (
			<SessionStart
				appId={profile.id}
				readOnly={readOnly}
				compact={props.compact}
				reload={arrangement.refetch}
				arrangement={arrangement.data}
			>
				{rule}
				{undo}
			</SessionStart>
		);
	}
	if (profile?.start === "photos") {
		return (
			<div className="grid gap-8">
				<PhotoStart readOnly={readOnly} arrangement={arrangement.data} />
				{rule}
				{undo}
			</div>
		);
	}
	const Screen = profile === null || profile.isDefault ? PersonalHome : Home;
	return (
		<Screen readOnly={readOnly} compact={props.compact} sections={props.sections}>
			{rule}
		</Screen>
	);
}

function PersonalHome(props: HomeProps & { readonly children: ReactNode }) {
	const journal = useRyotQuery(journalQuery, undefined);
	if (journal.isPending) {
		return <HomeLoading />;
	}
	return <Home {...props} journal={{ data: journal.data, retry: journal.refetch }} />;
}

function AppRule(props: { readonly rule: NonNullable<AppProfile["rule"]> }) {
	const headingId = useId();
	return (
		<section className="grid gap-3" aria-labelledby={headingId}>
			<h2 id={headingId} className="text-label font-semibold text-text-muted">
				{props.rule.name}
			</h2>
			<QuestionResults reruns={0} question={props.rule.question} />
		</section>
	);
}

function HomeLoading() {
	const t = useT();
	return (
		<div role="status" className="grid gap-3" aria-label={t(kernelMessage("client.home.loading"))}>
			<Skeleton className="h-4 w-24 rounded-md" />
			<div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
				<Skeleton className="h-14 rounded-lg" />
				<Skeleton className="h-14 rounded-lg" />
				<Skeleton className="h-14 rounded-lg" />
			</div>
			<Skeleton className="h-24 rounded-lg" />
		</div>
	);
}

function Home(
	props: HomeProps & { readonly children: ReactNode; readonly journal?: JournalState },
) {
	const t = useT();
	const arrangement = useRyotQuery(arrangementQuery);
	const home = useRyotQuery(homeQuery);
	const [logging, setLogging] = useState(false);
	const data = arrangement.data;
	if (arrangement.isPending || home.isPending) {
		return <HomeLoading />;
	}
	const journal = props.journal?.data;
	const actions = data === undefined ? [] : dailyActions(data);
	const pins = data === undefined ? [] : pinnedActions(data);
	const numeric = props.readOnly ? [] : (home.data?.actions ?? []);
	const empty = journal !== undefined && !hasActivity(journal);
	const canLog = !props.readOnly && actions.length > 0;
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
	} else if (!empty && pins.length > 0) {
		quick = (
			<PinnedActions
				pins={pins}
				numeric={numeric}
				arrangement={data}
				readOnly={props.readOnly}
				reload={arrangement.refetch}
			/>
		);
	} else if (!empty) {
		quick = <DailyActions compact={false} numeric={numeric} actions={actions.slice(0, 4)} />;
	}
	return (
		<div className="@container mx-auto grid w-full max-w-6xl min-w-0 grid-cols-1 gap-6">
			{canLog ? (
				<div className="flex justify-end">
					<Button size="sm" onClick={() => setLogging(true)}>
						<AppIcon size="sm" name="plus" />
						{t(kernelMessage("client.home.journal.log"))}
					</Button>
				</div>
			) : null}
			{logging ? (
				<Dialog
					onClose={() => setLogging(false)}
					placement={props.compact ? "sheet" : "center"}
					title={t(kernelMessage("client.home.journal.log"))}
					closeLabel={t(kernelMessage("common.action.close"))}
				>
					<DailyActions compact numeric={numeric} actions={actions} />
				</Dialog>
			) : null}
			{empty ? <GetStarted actions={actions} numeric={numeric} readOnly={props.readOnly} /> : null}
			<div className="grid min-w-0 grid-cols-1 items-start gap-6 @4xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] @4xl:gap-8">
				<div className="min-w-0">{props.sections}</div>
				<aside className="grid min-w-0 content-start gap-6">
					{journal !== undefined && !props.readOnly ? <Composer /> : null}
					{quick}
					<ShortcutList collapseEmpty compact={props.compact} readOnly={props.readOnly} />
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
			{props.children}
			<UndoLatestChange readOnly={props.readOnly} />
		</div>
	);
}
