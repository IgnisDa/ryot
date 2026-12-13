import type {
	ApplicationArrangement,
	ApplicationDestination,
} from "@ryot-io/contract/modules/applications/schemas";
import type { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	buttonClassName,
	EmptyState,
	MenuButton,
	type MenuItem,
	Notice,
	RowGroup,
	SearchField,
	Skeleton,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useId, useState } from "react";

import { arrangementQuery } from "#/modules/applications/service";
import { HomeLink } from "#/modules/home/home-link";

import { type DirectoryEdits, useDirectoryEdits } from "./directory-edits";
import { trackersQuery } from "./service";

type Arrangement = typeof ApplicationArrangement.Type;

type Tracker = { readonly name: string; readonly destination: ApplicationDestination };

const rowClassName = "flex min-h-14 items-center gap-2 py-2 pr-2 pl-4";

const linkClassName =
	"-my-2 -ml-4 flex min-w-0 flex-1 items-center gap-3 self-stretch py-2 pl-4 transition-colors duration-100 hover:bg-hover motion-reduce:transition-none";

export function TrackerList(props: { readonly readOnly: boolean }) {
	const t = useT();
	const arrangement = useRyotQuery(arrangementQuery);
	const trackers = useRyotQuery(trackersQuery);
	if (arrangement.data === undefined) {
		return arrangement.isError ? (
			<StatusMessage
				tone="error"
				action={{
					onClick: arrangement.refetch,
					label: t(kernelMessage("common.action.try-again")),
				}}
			>
				{t(kernelMessage("client.trackers.load-failed"))}
			</StatusMessage>
		) : (
			<div role="status" className="grid gap-2">
				<span className="sr-only">{t(kernelMessage("client.trackers.loading"))}</span>
				<Skeleton className="h-16 rounded-lg" />
				<Skeleton className="h-16 rounded-lg" />
			</div>
		);
	}
	return (
		<TrackerDirectory
			readOnly={props.readOnly}
			reload={arrangement.refetch}
			arrangement={arrangement.data}
			archived={(trackers.data ?? []).filter((tracker) => tracker.retired)}
		/>
	);
}

function TrackerSection(props: {
	readonly label?: string;
	readonly title?: string;
	readonly children: ReactNode;
	readonly description?: string;
}) {
	const headingId = useId();
	return (
		<section
			className="grid gap-2"
			aria-label={props.label}
			aria-labelledby={props.title === undefined ? undefined : headingId}
		>
			{props.title === undefined ? null : (
				<div className="grid gap-0.5">
					<h2 id={headingId} className="text-label font-semibold text-text-muted">
						{props.title}
					</h2>
					{props.description === undefined ? null : (
						<p className="text-label text-text-subtle">{props.description}</p>
					)}
				</div>
			)}
			<RowGroup>
				<ul className="divide-y divide-border">{props.children}</ul>
			</RowGroup>
		</section>
	);
}

function ShownTracker(props: {
	readonly pinned: boolean;
	readonly tracker: Tracker;
	readonly edits: DirectoryEdits;
}) {
	const t = useT();
	const navigate = useNavigate();
	const { name, destination } = props.tracker;
	const tracker = destination.tracker;
	if (tracker === undefined) {
		return null;
	}
	const { key } = destination;
	const editLabel = t(kernelMessage("client.trackers.edit"));
	let edit: null | MenuItem = null;
	if (destination.kind === "tracker") {
		edit = {
			key: "edit",
			icon: "pencil",
			label: editLabel,
			onSelect: () =>
				void navigate({ to: "/trackers/$trackerId/edit", params: { trackerId: destination.slug } }),
		};
	} else if (tracker.fields) {
		edit = {
			key: "edit",
			icon: "pencil",
			label: editLabel,
			onSelect: () => void navigate({ search: { key }, to: "/tracker-fields" }),
		};
	}
	const items: MenuItem[] = [
		{
			key: "pin",
			icon: "house",
			disabled: props.edits.disabled,
			onSelect: () => props.edits.pin(key, !props.pinned),
			label: t(kernelMessage(props.pinned ? "client.trackers.unpin" : "client.trackers.pin")),
		},
		...(edit === null ? [] : [edit]),
		{
			key: "hide",
			icon: "eye",
			disabled: props.edits.disabled,
			onSelect: () => props.edits.hide(key),
			label: t(kernelMessage("client.trackers.hide")),
		},
	];
	return (
		<li className={rowClassName}>
			<HomeLink href={destination.href} className={linkClassName}>
				<AppIcon name={destination.icon} className="shrink-0 text-text-muted" />
				<span className="grid min-w-0 flex-1">
					<span className="truncate text-body font-medium text-text">{name}</span>
					{props.pinned ? (
						<span className="truncate text-label text-text-muted">
							{t(kernelMessage("client.trackers.pinned"))}
						</span>
					) : null}
				</span>
			</HomeLink>
			<HomeLink
				href={tracker.actionHref}
				className={buttonClassName("secondary", "sm")}
				aria-label={t(kernelMessage("client.trackers.record.named", { name }))}
			>
				<AppIcon name="plus" />
				{t(kernelMessage("client.trackers.record"))}
			</HomeLink>
			<MenuButton items={items} label={t(kernelMessage("client.trackers.options", { name }))} />
		</li>
	);
}

function TrackerDirectory(props: {
	readonly readOnly: boolean;
	readonly reload: () => void;
	readonly arrangement: Arrangement;
	readonly archived: readonly TrackerDefinition[];
}) {
	const t = useT();
	const [search, setSearch] = useState("");
	const edits = useDirectoryEdits(props);
	const { arrangement } = props;
	const all = arrangement.catalog.flatMap((destination) =>
		destination.tracker === undefined
			? []
			: [{ destination, name: formatDisplayText(t, destination.name) }],
	);
	if (all.length === 0 && props.archived.length === 0) {
		return (
			<RowGroup>
				<EmptyState
					icon={<AppIcon size="lg" name="layers-3" />}
					title={t(kernelMessage("client.trackers.empty.title"))}
					description={t(kernelMessage("client.trackers.empty.description"))}
				/>
			</RowGroup>
		);
	}
	const query = search.trim().toLocaleLowerCase();
	const matches = (name: string) => name.toLocaleLowerCase().includes(query);
	const byKey = new Map(all.map((tracker) => [tracker.destination.key, tracker]));
	const shown = arrangement.active.flatMap((key) => {
		const tracker = byKey.get(key);
		return tracker === undefined || !matches(tracker.name) ? [] : [tracker];
	});
	const active = new Set(arrangement.active);
	const hidden = all.filter(
		(tracker) => !active.has(tracker.destination.key) && matches(tracker.name),
	);
	const archived = props.archived.filter((tracker) => matches(tracker.name));
	const pinned = new Set(arrangement.pinnedActions ?? []);
	const nothingMatches = shown.length + hidden.length + archived.length === 0;
	return (
		<div className="grid gap-6">
			<SearchField
				value={search}
				onChange={setSearch}
				label={t(kernelMessage("client.trackers.search"))}
			/>
			{edits.failure === null ? null : <Notice tone="danger">{t(edits.failure)}</Notice>}
			{nothingMatches ? (
				<RowGroup>
					<EmptyState
						icon={<AppIcon size="lg" name="search-x" />}
						title={t(kernelMessage("client.trackers.search.empty"))}
					/>
				</RowGroup>
			) : null}
			{shown.length === 0 ? null : (
				<TrackerSection label={t(kernelMessage("client.trackers.shown"))}>
					{shown.map((tracker) => (
						<ShownTracker
							edits={edits}
							tracker={tracker}
							key={tracker.destination.key}
							pinned={pinned.has(tracker.destination.key)}
						/>
					))}
				</TrackerSection>
			)}
			{hidden.length === 0 ? null : (
				<TrackerSection
					title={t(kernelMessage("client.trackers.hidden"))}
					description={t(kernelMessage("client.trackers.hidden.description"))}
				>
					{hidden.map(({ name, destination }) => (
						<li key={destination.key} className={rowClassName}>
							<span className="flex min-w-0 flex-1 items-center gap-3">
								<AppIcon name={destination.icon} className="shrink-0 text-text-subtle" />
								<span className="truncate text-body font-medium text-text-muted">{name}</span>
							</span>
							<Button
								size="sm"
								variant="secondary"
								disabled={edits.disabled}
								onClick={() => edits.show(destination.key)}
								aria-label={t(kernelMessage("client.trackers.show.named", { name }))}
							>
								<AppIcon name="eye" />
								{t(kernelMessage("client.trackers.show"))}
							</Button>
						</li>
					))}
				</TrackerSection>
			)}
			{archived.length === 0 ? null : (
				<TrackerSection title={t(kernelMessage("client.trackers.archived"))}>
					{archived.map((tracker) => (
						<li key={tracker.id}>
							<Link
								to="/trackers/$trackerId"
								params={{ trackerId: tracker.id }}
								search={{ log: undefined, item: undefined, entry: undefined }}
								className="flex min-h-14 items-center gap-3 px-4 py-2 transition-colors duration-100 hover:bg-hover motion-reduce:transition-none"
							>
								<AppIcon name="archive" className="shrink-0 text-text-subtle" />
								<span className="min-w-0 flex-1 truncate text-body font-medium text-text-muted">
									{tracker.name}
								</span>
								<AppIcon name="chevron-right" className="shrink-0 text-text-subtle" />
							</Link>
						</li>
					))}
				</TrackerSection>
			)}
		</div>
	);
}
