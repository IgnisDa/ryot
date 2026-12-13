import type { ApplicationArrangement } from "@ryot-io/contract/modules/applications/schemas";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import { RowGroup, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect } from "effect";
import { useRef, useState } from "react";

import { arrangementQuery } from "#/modules/applications/service";
import { arrangedDestinations, HISTORY_HREF } from "#/modules/shell/destinations";
import {
	editNavigationMutation,
	isNavigationConflict,
	type NavigationEdit,
} from "#/modules/shell/navigation-editor/service";

import { HomeLink } from "./home-link";
import { HomePages, type SuggestedPages } from "./pages";
import { ShortcutList } from "./shortcut-list";
import { HomeSummaries, SUMMARY_LIMIT } from "./summaries";

export function HomeShortcuts(props: { readonly compact: boolean; readonly readOnly: boolean }) {
	const t = useT();
	const arrangement = useRyotQuery(arrangementQuery);
	const data = arrangement.data;
	const suggested = useSuggestedPages(data, props.readOnly, arrangement.refetch);
	const pages = data === undefined ? undefined : arrangedDestinations(data);
	const summaries = (pages ?? [])
		.flatMap(({ destination }) => (destination?.summary === true ? [destination] : []))
		.slice(0, SUMMARY_LIMIT);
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
			<HomePages pages={pages} suggested={suggested} />
		);
	const firstUse = pages?.length === 0;
	return (
		<div className="grid gap-8">
			{firstUse ? pagesSection : null}
			<ShortcutList compact={props.compact} readOnly={props.readOnly} />
			<HomeSummaries destinations={summaries} />
			{firstUse ? null : pagesSection}
			<RowGroup>
				<MoreLink
					icon="download"
					href="/settings/import-data"
					title={kernelMessage("client.home.import")}
					description={kernelMessage("client.home.import.description")}
				/>
				<MoreLink icon="history" href={HISTORY_HREF} title={kernelMessage("client.home.history")} />
				<MoreLink icon="settings" href="/settings" title={kernelMessage("client.home.settings")} />
			</RowGroup>
		</div>
	);
}

function MoreLink(props: {
	readonly icon: string;
	readonly href: string;
	readonly title: Message;
	readonly description?: Message;
}) {
	const t = useT();
	return (
		<HomeLink
			href={props.href}
			className="flex min-h-14 items-center gap-4 px-4 py-3 transition-colors duration-100 hover:bg-hover motion-reduce:transition-none"
		>
			<AppIcon name={props.icon} className="shrink-0 text-text-muted" />
			<span className="grid min-w-0 flex-1">
				<span className="text-body font-medium text-text">{t(props.title)}</span>
				{props.description === undefined ? null : (
					<span className="text-label text-text-muted">{t(props.description)}</span>
				)}
			</span>
			<AppIcon name="chevron-right" className="shrink-0 text-text-subtle" />
		</HomeLink>
	);
}

function useSuggestedPages(
	arrangement: undefined | typeof ApplicationArrangement.Type,
	readOnly: boolean,
	reload: () => void,
): null | SuggestedPages {
	const schedule = useRyotSchedule();
	const mutation = useRyotMutation(editNavigationMutation);
	const unconfirmed = useRef<null | NavigationEdit>(null);
	const [failure, setFailure] = useState<null | Message>(null);
	if (!Array.isArray(arrangement?.selection)) {
		return null;
	}
	const onUse = () => {
		const edit = unconfirmed.current ?? {
			kind: "select",
			selection: null,
			idempotencyKey: createUuid(),
			expectedRevision: arrangement.revision,
			submittedAt: new Date(schedule.now()).toISOString(),
		};
		unconfirmed.current = edit;
		setFailure(null);
		void Effect.runPromise(
			mutation.mutateEffect(edit).pipe(
				Effect.match({
					onSuccess: () => {
						unconfirmed.current = null;
					},
					onFailure: (error) => {
						const changed = isNavigationConflict(error);
						if (changed) {
							unconfirmed.current = null;
							reload();
						}
						setFailure(kernelMessage(changed ? "client.home.changed" : "client.home.edit-failed"));
					},
				}),
			),
		);
	};
	return { onUse, failure, pending: mutation.isPending, disabled: readOnly || mutation.isPending };
}
