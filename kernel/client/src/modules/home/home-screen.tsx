import type { Journal } from "@ryot-io/contract/modules/applications/history";
import type { AppProfile } from "@ryot-io/contract/modules/applications/profiles";
import type { ApplicationArrangement } from "@ryot-io/contract/modules/applications/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import { Button, RowGroup, Skeleton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect } from "effect";
import { Fragment, type ReactNode, useId, useRef, useState } from "react";

import { readAppId } from "#/api/application-id";
import { directoryQuery } from "#/modules/applications/profiles";
import { arrangementQuery } from "#/modules/applications/service";
import { ASSISTANT_NAME } from "#/modules/assistant/presentation";
import { QuestionResults } from "#/modules/questions/results";
import { HISTORY_HREF } from "#/modules/shell/destinations";
import {
	editNavigationMutation,
	type NavigationEdit,
} from "#/modules/shell/navigation-editor/service";
import { UpgradeNotice } from "#/modules/upgrade-report/notice";

import { DailyActions, dailyActions } from "./daily-actions";
import { HomeLink } from "./home-link";
import { JournalFeed } from "./journal-feed";
import { journalQuery } from "./journal-service";
import { UndoLatestChange } from "./latest-change";
import {
	DEFAULT_HOME_LAYOUT,
	homeActions,
	homeLayout,
	homePages,
	type HomeSection,
	homeSummaries,
	listCandidates,
} from "./layout";
import { HomeLayoutEditor } from "./layout-editor";
import { HomePages, type PageSelection } from "./pages";
import { PinnedActions } from "./pinned-actions";
import { homeChangeFailure, homeQuery } from "./service";
import { ShortcutList } from "./shortcut-list";
import { PhotoStart, SessionStart } from "./start";
import { HomeSummaries } from "./summaries";
import { JournalLinks, MoreLink, WelcomeIntro } from "./welcome";

type HomeProps = { readonly compact: boolean; readonly readOnly: boolean };

const profileOf = (apps: readonly AppProfile[], id: null | string) =>
	apps.find((app) => (id === null ? app.isDefault : app.id === id)) ?? null;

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
	if (profile?.isDefault === true && arrangement.data?.layout === undefined) {
		return arrangement.isPending ? (
			<HomeLoading />
		) : (
			<PersonalHome readOnly={readOnly} compact={props.compact}>
				{rule}
			</PersonalHome>
		);
	}
	return (
		<NormalHome
			readOnly={readOnly}
			compact={props.compact}
			askAssistant={profile !== null && !profile.isDefault && !readOnly}
		>
			{rule}
		</NormalHome>
	);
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

function usePageSelection(
	arrangement: undefined | typeof ApplicationArrangement.Type,
	readOnly: boolean,
	reload: () => void,
): null | PageSelection {
	const schedule = useRyotSchedule();
	const mutation = useRyotMutation(editNavigationMutation);
	const unconfirmed = useRef<null | { readonly key: string; readonly edit: NavigationEdit }>(null);
	const [failure, setFailure] = useState<null | Message>(null);
	if (arrangement === undefined) {
		return null;
	}
	const select = (selection: null | readonly string[], onSaved?: () => void) => {
		const key = JSON.stringify([arrangement.revision, selection]);
		const edit: NavigationEdit =
			unconfirmed.current?.key === key
				? unconfirmed.current.edit
				: {
						selection,
						kind: "select",
						idempotencyKey: createUuid(),
						expectedRevision: arrangement.revision,
						submittedAt: new Date(schedule.now()).toISOString(),
					};
		unconfirmed.current = { key, edit };
		setFailure(null);
		void Effect.runPromise(
			mutation.mutateEffect(edit).pipe(
				Effect.match({
					onFailure: homeChangeFailure(unconfirmed, reload, setFailure),
					onSuccess: () => {
						unconfirmed.current = null;
						onSaved?.();
					},
				}),
			),
		);
	};
	return {
		select,
		failure,
		pending: mutation.isPending,
		dismissFailure: () => setFailure(null),
		disabled: readOnly || mutation.isPending,
		untouched: arrangement.selection === null,
	};
}

function NormalHome(
	props: HomeProps & { readonly children: ReactNode; readonly askAssistant: boolean },
) {
	const t = useT();
	const arrangement = useRyotQuery(arrangementQuery);
	const data = arrangement.data;
	const layout = data === undefined ? DEFAULT_HOME_LAYOUT : homeLayout(data);
	const selection = usePageSelection(data, props.readOnly, arrangement.refetch);
	const customize = useRef<HTMLButtonElement>(null);
	const [customizing, setCustomizing] = useState(false);
	const pages = data === undefined ? undefined : homePages(data, layout);
	const catalog = data === undefined ? [] : listCandidates(data, "pages");
	const home = useRyotQuery(homeQuery);
	const pins = data === undefined ? [] : homeActions(data, layout);
	const shows = (section: HomeSection) =>
		layout.mode !== "empty" && layout.sections.includes(section);
	const journal = layout.mode === "journal";
	const startHere =
		journal &&
		data?.layout === undefined &&
		shows("pages") &&
		(pages?.length === 0 ||
			(data?.selection === null && pins.length === 0 && home.data?.home.length === 0));
	const pagesSection =
		data === undefined && arrangement.isError ? (
			<StatusMessage
				tone="error"
				action={{
					onClick: arrangement.refetch,
					label: t(kernelMessage("common.action.try-again")),
				}}
			>
				{t(kernelMessage("client.home.pages.load-failed"))}
			</StatusMessage>
		) : (
			<HomePages
				pages={pages}
				catalog={catalog}
				compact={props.compact}
				selection={layout.pages === null ? selection : null}
			/>
		);
	const importLink = (
		<MoreLink
			icon="download"
			href="/settings/import-data"
			title={kernelMessage("client.home.import")}
			description={kernelMessage("client.home.import.description")}
		/>
	);
	const sections = {
		pages: startHere ? null : pagesSection,
		summaries: (
			<HomeSummaries destinations={data === undefined ? [] : homeSummaries(data, layout)} />
		),
		shortcuts: (
			<ShortcutList
				compact={props.compact}
				readOnly={props.readOnly}
				collapseEmpty={shows("actions") && pins.length > 0}
			/>
		),
		actions:
			data === undefined ? null : (
				<PinnedActions
					pins={pins}
					arrangement={data}
					readOnly={props.readOnly}
					reload={arrangement.refetch}
				/>
			),
	} satisfies Record<HomeSection, ReactNode>;
	return (
		<div className="grid gap-8">
			{startHere ? pagesSection : null}
			{startHere ? (
				<RowGroup>
					{props.askAssistant ? (
						<MoreLink
							icon="sparkles"
							href="/assistant"
							description={kernelMessage("client.app-start.empty.ask.description")}
							title={kernelMessage("client.app-start.empty.ask", { name: ASSISTANT_NAME })}
						/>
					) : null}
					{importLink}
				</RowGroup>
			) : null}
			{layout.sections.filter(shows).map((section) => (
				<Fragment key={section}>{sections[section]}</Fragment>
			))}
			{props.children}
			<UndoLatestChange readOnly={props.readOnly} />
			{journal ? (
				<RowGroup>
					{startHere ? null : importLink}
					<MoreLink
						icon="layers-3"
						href="/trackers"
						title={kernelMessage("client.trackers.title")}
						description={kernelMessage("client.trackers.manage.description")}
					/>
					<MoreLink
						icon="history"
						href={HISTORY_HREF}
						title={kernelMessage("client.home.history")}
					/>
					<MoreLink
						icon="settings"
						href="/settings"
						title={kernelMessage("client.home.settings")}
					/>
				</RowGroup>
			) : null}
			{data === undefined ? null : (
				<Button
					size="sm"
					ref={customize}
					variant="ghost"
					disabled={props.readOnly}
					onClick={() => setCustomizing(true)}
					className={layout.mode === "empty" ? "justify-self-center" : "justify-self-start"}
				>
					<AppIcon name="sliders-horizontal" />
					{t(kernelMessage("client.home.customize"))}
				</Button>
			)}
			{customizing && data !== undefined ? (
				<HomeLayoutEditor
					arrangement={data}
					triggerRef={customize}
					compact={props.compact}
					readOnly={props.readOnly}
					reload={arrangement.refetch}
					onClose={() => setCustomizing(false)}
				/>
			) : null}
		</div>
	);
}

const hasActivity = (journal: Journal) =>
	journal.recent.length > 0 || journal.memories.length > 0 || journal.ongoing.length > 0;

function PersonalHome(props: HomeProps & { readonly children: ReactNode }) {
	const t = useT();
	const arrangement = useRyotQuery(arrangementQuery);
	const journal = useRyotQuery(journalQuery, undefined);
	const home = useRyotQuery(homeQuery);
	const data = arrangement.data;
	const selection = usePageSelection(data, props.readOnly, arrangement.refetch);
	const customize = useRef<HTMLButtonElement>(null);
	const [customizing, setCustomizing] = useState(false);
	const pins = data === undefined ? [] : homeActions(data, DEFAULT_HOME_LAYOUT);
	const firstRun = journal.data !== undefined && !hasActivity(journal.data);
	const allActions = data ? dailyActions(data) : [];
	const numeric = props.readOnly ? [] : (home.data?.actions ?? []);
	let actions: ReactNode = null;
	if (data === undefined) {
		actions = (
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
	} else if (pins.length > 0) {
		actions = (
			<PinnedActions
				pins={pins}
				numeric={numeric}
				arrangement={data}
				readOnly={props.readOnly}
				reload={arrangement.refetch}
			/>
		);
	} else {
		actions = (
			<DailyActions
				numeric={numeric}
				compact={!firstRun}
				actions={allActions.slice(0, firstRun ? 6 : 4)}
			/>
		);
	}
	if (journal.isPending || home.isPending) {
		return <HomeLoading />;
	}
	const shortcuts = (
		<ShortcutList
			collapseEmpty
			compact={props.compact}
			readOnly={props.readOnly}
			inlineEmpty={home.data?.home.length === 0}
		/>
	);
	const listed = (home.data?.home.length ?? 0) > 0 || home.isError;
	const quickActions = (
		<>
			{actions}
			{listed ? shortcuts : null}
		</>
	);
	return (
		<div className="mx-auto grid w-full max-w-6xl min-w-0 grid-cols-1 gap-6">
			{journal.data ? (
				<JournalFeed
					journal={journal.data}
					actions={quickActions}
					readOnly={props.readOnly}
					welcome={firstRun ? <WelcomeIntro /> : null}
					phoneLog={props.compact && !!data?.guidedNavigation}
					log={
						allActions.length ? (
							<DailyActions compact numeric={numeric} actions={allActions} />
						) : null
					}
					explore={
						allActions.length ? (
							<div className="flex flex-wrap gap-2">
								{allActions.map((action) => (
									<HomeLink
										key={action.key}
										href={action.href}
										className="flex min-h-11 items-center gap-2 rounded-pill border border-border bg-surface px-4 text-label hover:bg-hover"
									>
										<AppIcon name={action.icon} />
										{formatDisplayText(t, action.name)}
									</HomeLink>
								))}
							</div>
						) : null
					}
				/>
			) : (
				<>
					{quickActions}
					<StatusMessage
						tone="error"
						action={{
							onClick: journal.refetch,
							label: t(kernelMessage("common.action.try-again")),
						}}
					>
						{t(kernelMessage("client.home.journal.load-failed"))}
					</StatusMessage>
				</>
			)}
			<UpgradeNotice />
			{firstRun ? (
				<JournalLinks
					selection={selection}
					readOnly={props.readOnly}
					catalog={data === undefined ? [] : listCandidates(data, "pages")}
				/>
			) : null}
			{props.children}
			<UndoLatestChange readOnly={props.readOnly} />
			<details className="text-label text-text-muted">
				<summary className="cursor-pointer py-2">
					{t(kernelMessage("client.home.journal.options"))}
				</summary>
				<div className="flex flex-wrap items-center gap-2">
					{data === undefined ? null : (
						<Button
							size="sm"
							ref={customize}
							variant="ghost"
							disabled={props.readOnly}
							onClick={() => setCustomizing(true)}
						>
							<AppIcon name="sliders-horizontal" />
							{t(kernelMessage("client.home.customize"))}
						</Button>
					)}
					{listed ? null : shortcuts}
				</div>
			</details>
			{customizing && data !== undefined ? (
				<HomeLayoutEditor
					arrangement={data}
					triggerRef={customize}
					compact={props.compact}
					readOnly={props.readOnly}
					reload={arrangement.refetch}
					onClose={() => setCustomizing(false)}
				/>
			) : null}
		</div>
	);
}
