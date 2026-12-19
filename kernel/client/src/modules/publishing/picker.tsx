import type {
	PageSection,
	PublishedSection,
	ShareSources,
	ShareTarget,
} from "@ryot-io/contract/modules/publishing/schemas";
import { PageSection as PageSectionSchema } from "@ryot-io/contract/modules/publishing/schemas";
import { EntitySchemaSlug } from "@ryot-io/contract/schema/brands";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	paginationItems,
	useRyotInfiniteQuery,
	useRyotMutation,
	useRyotQuery,
} from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	chooseBrowserFile,
	Field,
	IconButton,
	LoadMoreButton,
	SearchField,
	Skeleton,
	TextField,
} from "@ryot-io/plugin-ui-sdk";
import { formatDate } from "@ryot-io/plugin-ui-sdk/datetime";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { useNavigate } from "@tanstack/react-router";
import { Array as Arr, Effect, Schema } from "effect";
import { lazy, type ReactNode, Suspense, useState } from "react";

import { EntityPickerModal } from "#/modules/provider-add/modal";
import { pageInput, trackerPageParam, trackerPageQuery } from "#/modules/trackers/records-service";
import { trackersQuery } from "#/modules/trackers/service";
import { SheetModal } from "#/modules/ui/sheet-modal";

import { SharingFailure } from "./controls";
import { newSectionId } from "./draft";
import { sourcesQuery, startMutation } from "./service";
import { PHOTO_TYPES, usePhotoUpload } from "./settings";
import { usePreview } from "./share";
import { ownText, PublishedAnswer, usePublishedText } from "./values";

const Glance = lazy(() => import("./glance"));

const MEASURES_AT_A_GLANCE = 3;
/** How many numbers one preview can read at a time. */
const NUMBERS_AT_ONCE = 12;

type ItemKind = ShareSources["items"][number];
type NumbersOption = ShareSources["numbers"][number];

/** The item kinds to choose from, as the picker of a plugin's own items needs them. */
export const itemSchema = ({ pluginId, entitySchemaSlug }: Omit<ItemKind, "label">) => ({
	owner: { pluginId, kind: "plugin" as const },
	slug: EntitySchemaSlug.make(entitySchemaSlug),
});

export type Picked = {
	/** What the library calls it, for a page that has no title yet. */
	readonly name: string;
	readonly section: PageSection;
};

function Group({ label, children }: { readonly label: Text; readonly children: ReactNode }) {
	return (
		<section className="grid min-w-0 gap-2">
			<h3 className="text-label font-semibold">{label}</h3>
			{children}
		</section>
	);
}

function Option({
	icon,
	name,
	busy,
	onPick,
}: {
	readonly name: string;
	readonly icon?: string;
	readonly busy?: boolean;
	readonly onPick: () => void;
}) {
	return (
		<li>
			<button
				type="button"
				disabled={busy}
				onClick={onPick}
				className="flex w-full min-w-0 items-center gap-3 px-1 py-2.5 text-left hover:bg-hover disabled:opacity-50 pointer-coarse:min-h-12"
			>
				{icon === undefined ? null : <AppIcon name={icon} className="shrink-0 text-text-muted" />}
				<span className="min-w-0 flex-1 truncate">{name}</span>
			</button>
		</li>
	);
}

const Options = ({ children }: { readonly children: ReactNode }) => (
	<ul className="divide-y divide-border border-y border-border">{children}</ul>
);

type View =
	| { readonly kind: "all" }
	| { readonly kind: "link" }
	| { readonly kind: "item"; readonly item: ItemKind }
	| { readonly name: string; readonly kind: "entries"; readonly trackerId: string };

/** Everything a page can show, taken from the person's own library. */
export function SectionPicker({
	only,
	onPick,
	onClose,
	sections,
}: {
	/** Offers lists alone, for a page that starts from one. */
	readonly only?: "lists";
	readonly onClose: () => void;
	readonly sections: readonly PageSection[];
	readonly onPick: (picked: Picked) => void;
}) {
	const t = useT();
	const navigate = useNavigate();
	const sources = useRyotQuery(sourcesQuery);
	const trackers = useRyotQuery(trackersQuery);
	const start = useRyotMutation(startMutation);
	const photo = usePhotoUpload();
	const [search, setSearch] = useState("");
	const [view, setView] = useState<View>({ kind: "all" });
	const title = t(
		only === "lists"
			? kernelMessage("client.shared-pages.pick-list")
			: kernelMessage("client.shared-pages.add-section"),
	);
	const busy = start.isPending || photo.uploading;

	const add = (target: ShareTarget) => {
		void Effect.runPromise(
			start.mutateEffect({ target, kind: "target" }).pipe(
				Effect.match({
					onFailure: () => undefined,
					onSuccess: (page) => {
						const section = page.sections.at(0);
						if (section) {
							onPick({
								name: page.title,
								section: section.kind === "item" ? section : { ...section, heading: page.title },
							});
						}
					},
				}),
			),
		);
	};

	if (view.kind === "item") {
		return (
			<EntityPickerModal
				schema={itemSchema(view.item)}
				onClose={() => setView({ kind: "all" })}
				onCreate={(href) => void navigate({ href })}
				onComplete={(outcome) => {
					const entityId = outcome.kind === "selected" ? outcome.entityIds.at(0) : undefined;
					setView({ kind: "all" });
					if (entityId !== undefined) {
						add({ entityId, kind: "item" });
					}
				}}
			/>
		);
	}

	const term = search.trim().toLocaleLowerCase();
	const matches = (name: string) => name.toLocaleLowerCase().includes(term);
	const { data } = sources;
	const lists = (data?.lists ?? [])
		.map(({ icon, name, source }) => ({ icon, source, name: formatDisplayText(t, name) }))
		.filter(({ name }) => matches(name));
	const whole = only === undefined;
	const items = (whole ? (data?.items ?? []) : [])
		.map((item) => ({ item, name: formatDisplayText(t, item.label) }))
		.filter(({ name }) => matches(name));
	const tracked = (whole ? (trackers.data ?? []) : [])
		.map(({ id, name }) => ({ id, name }))
		.filter(({ name }) => matches(name));
	const numbers = (whole ? (data?.numbers ?? []) : []).filter(
		({ name, label }) => matches(name ?? "") || matches(formatDisplayText(t, label)),
	);
	const own = whole
		? [
				{
					icon: "file-text",
					name: t(kernelMessage("client.shared-pages.kind.text")),
					pick: () => onPick({ name: "", section: { kind: "text", id: newSectionId(sections) } }),
				},
				{
					icon: "image",
					name: t(kernelMessage("client.shared-pages.kind.photo")),
					pick: () =>
						chooseBrowserFile(PHOTO_TYPES, (file) => {
							if (file !== null) {
								photo.upload(file, (image) =>
									onPick({
										name: "",
										section: { image, kind: "photo", id: newSectionId(sections) },
									}),
								);
							}
						}),
				},
				{
					icon: "link",
					pick: () => setView({ kind: "link" }),
					name: t(kernelMessage("client.shared-pages.kind.link")),
				},
			].filter(({ name }) => matches(name))
		: [];
	const nothing =
		data !== undefined &&
		lists.length + items.length + tracked.length + numbers.length + own.length === 0;

	const body = () => {
		if (view.kind === "link") {
			return <LinkForm sections={sections} onAdd={(section) => onPick({ section, name: "" })} />;
		}
		if (view.kind === "entries") {
			return (
				<TrackerEntries
					busy={busy}
					trackerId={view.trackerId}
					onPick={(entryId) => add({ entryId, kind: "entry" })}
				/>
			);
		}
		if (data === undefined) {
			return sources.isError ? (
				<SharingFailure error={sources.error} />
			) : (
				<div
					role="status"
					className="grid gap-3"
					aria-label={t(kernelMessage("common.status.loading"))}
				>
					<Skeleton className="h-12 rounded-md" />
					<Skeleton className="h-12 rounded-md" />
					<Skeleton className="h-12 rounded-md" />
				</div>
			);
		}
		return (
			<>
				<SearchField
					value={search}
					onChange={setSearch}
					label={t(kernelMessage("common.action.search"))}
				/>
				{nothing ? (
					<p role="status" className="text-text-muted">
						{t(
							term === ""
								? kernelMessage("client.shared-pages.no-lists")
								: kernelMessage("client.shared-pages.no-results"),
						)}
					</p>
				) : null}
				{own.length > 0 ? (
					<Group label={t(kernelMessage("client.shared-pages.group.words"))}>
						<Options>
							{own.map(({ icon, name, pick }) => (
								<Option key={icon} icon={icon} name={name} busy={busy} onPick={pick} />
							))}
						</Options>
					</Group>
				) : null}
				{lists.length > 0 ? (
					<Group label={t(kernelMessage("client.shared-pages.group.lists"))}>
						<Options>
							{lists.map(({ icon, name, source }) => (
								<Option
									name={name}
									busy={busy}
									icon={icon ?? "list"}
									key={JSON.stringify(source)}
									onPick={() => add({ source, kind: "list" })}
								/>
							))}
						</Options>
					</Group>
				) : null}
				{items.length + tracked.length > 0 ? (
					<Group label={t(kernelMessage("client.shared-pages.group.items"))}>
						<Options>
							{items.map(({ item, name }) => (
								<Option
									name={name}
									busy={busy}
									onPick={() => setView({ item, kind: "item" })}
									key={`${item.pluginId}/${item.entitySchemaSlug}`}
								/>
							))}
							{tracked.map(({ id, name }) => (
								<Option
									key={id}
									busy={busy}
									onPick={() => setView({ name, trackerId: id, kind: "entries" })}
									name={t(kernelMessage("client.shared-pages.entry-from", { tracker: name }))}
								/>
							))}
						</Options>
					</Group>
				) : null}
				{numbers.length > 0 ? (
					<Group label={t(kernelMessage("client.shared-pages.group.numbers"))}>
						<ul className="grid min-w-0 gap-3 sm:grid-cols-2">
							{Arr.chunksOf(numbers, NUMBERS_AT_ONCE).map((options) => (
								<Numbers
									busy={busy}
									options={options}
									key={JSON.stringify(options.map(({ query, arguments: args }) => [query, args]))}
									onPick={({ query, arguments: args }) =>
										add({ query, arguments: args, kind: "numbers" })
									}
								/>
							))}
						</ul>
					</Group>
				) : null}
			</>
		);
	};
	return (
		<SheetModal label={title} onClose={onClose}>
			<WindowHeader
				onClose={onClose}
				title={view.kind === "entries" ? ownText(view.name) : title}
				{...(view.kind === "all" ? {} : { onBack: () => setView({ kind: "all" }) })}
			/>
			<div className="grid min-h-0 flex-1 content-start gap-7 overflow-y-auto p-5">
				<SharingFailure error={start.error ?? photo.error} />
				{body()}
			</div>
		</SheetModal>
	);
}

function WindowHeader({
	title,
	onBack,
	onClose,
}: {
	readonly title: Text;
	readonly onBack?: () => void;
	readonly onClose: () => void;
}) {
	const t = useT();
	return (
		<header className="flex items-center gap-2 border-b border-border py-2 pr-2 pl-5">
			{onBack ? (
				<IconButton
					onClick={onBack}
					className="-ml-3"
					label={t(kernelMessage("common.action.back"))}
				>
					<AppIcon name="chevron-left" />
				</IconButton>
			) : null}
			<h2 className="min-w-0 flex-1 truncate text-heading font-semibold">{title}</h2>
			<IconButton onClick={onClose} label={t(kernelMessage("common.action.close"))}>
				<AppIcon name="x" />
			</IconButton>
		</header>
	);
}

/** Numbers show the person's own data, so they can tell them apart before choosing. */
function Numbers({
	busy,
	onPick,
	options,
}: {
	readonly busy: boolean;
	readonly options: readonly NumbersOption[];
	readonly onPick: (option: NumbersOption) => void;
}) {
	const t = useT();
	const { shown } = usePreview({
		title: "",
		byline: false,
		accent: "default",
		sections: options.map((option, index) => ({
			kind: "numbers",
			keepUpdated: false,
			query: option.query,
			id: `number-${index}`,
			arguments: option.arguments,
		})),
	});
	return options.map((option, index) => (
		<NumbersChoice
			busy={busy}
			onPick={() => onPick(option)}
			section={shown?.content.sections[index]}
			key={JSON.stringify([option.query, option.arguments])}
			name={option.name ?? formatDisplayText(t, option.label)}
		/>
	));
}

function LinkForm({
	onAdd,
	sections,
}: {
	readonly sections: readonly PageSection[];
	readonly onAdd: (section: PageSection) => void;
}) {
	const t = useT();
	const [url, setUrl] = useState("");
	const [invalid, setInvalid] = useState(false);
	return (
		<form
			className="grid gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				const section = Schema.decodeResult(PageSectionSchema)({
					kind: "link",
					url: url.trim(),
					id: newSectionId(sections),
				});
				if (section._tag === "Success") {
					onAdd(section.success);
				} else {
					setInvalid(true);
				}
			}}
		>
			<Field
				label={t(kernelMessage("client.shared-pages.link-url"))}
				error={invalid ? t(kernelMessage("client.shared-pages.link-invalid")) : undefined}
			>
				{(control) => (
					<TextField
						{...control}
						autoFocus
						type="url"
						value={url}
						inputMode="url"
						onChange={(event) => {
							setInvalid(false);
							setUrl(event.currentTarget.value);
						}}
					/>
				)}
			</Field>
			<Button type="submit" className="justify-self-start">
				{t(kernelMessage("client.shared-pages.add-section"))}
			</Button>
		</form>
	);
}

function TrackerEntries({
	busy,
	onPick,
	trackerId,
}: {
	readonly busy: boolean;
	readonly trackerId: string;
	readonly onPick: (entryId: string) => void;
}) {
	const t = useT();
	const formatters = useFormatters();
	const query = useRyotInfiniteQuery(trackerPageQuery, trackerId, {
		initialPageParam: trackerPageParam,
		getNextPageParam: ({ nextEntries }) => nextEntries,
		getPageInput: (id, offset: number | undefined) => pageInput({ trackerId: id }, offset),
	});
	const entries = paginationItems(
		query.pages,
		(page) => page.entries,
		({ id }) => id,
	);
	if (query.isPending) {
		return <Skeleton className="h-40 rounded-md" />;
	}
	return (
		<div className="grid gap-4">
			<SharingFailure error={query.error} />
			{entries.length === 0 && !query.isError ? (
				<p className="text-text-muted">{t(kernelMessage("client.shared-pages.no-entries"))}</p>
			) : (
				<Options>
					{entries.map(({ id, itemName, occurredAt }) => (
						<Option
							key={id}
							busy={busy}
							onPick={() => onPick(id)}
							name={t(
								kernelMessage("client.shared-pages.entry-name", {
									item: itemName,
									when: formatDate(formatters, "dateTime", occurredAt),
								}),
							)}
						/>
					))}
				</Options>
			)}
			{query.hasNextPage ? (
				<LoadMoreButton onClick={query.loadMore} isFetchingNextPage={query.isFetchingNextPage} />
			) : null}
		</div>
	);
}

function NumbersChoice({
	busy,
	name,
	onPick,
	section,
}: {
	readonly name: string;
	readonly busy: boolean;
	readonly onPick: () => void;
	readonly section: undefined | PublishedSection;
}) {
	const text = usePublishedText();
	const totals = section?.kind === "totals" ? section.items.at(0) : undefined;
	return (
		<li className="min-w-0">
			<button
				type="button"
				disabled={busy}
				onClick={onPick}
				className="grid size-full min-w-0 content-start gap-3 rounded-lg border border-border p-4 text-left hover:border-border-emphasis hover:bg-hover disabled:opacity-50"
			>
				<span className="font-medium break-words">{name}</span>
				{section === undefined ? <Skeleton className="h-12 rounded-md" /> : null}
				{section?.kind === "series" ? (
					<Suspense fallback={<Skeleton className="h-12 rounded-md" />}>
						<Glance name={name} section={section} />
					</Suspense>
				) : null}
				{totals && section ? (
					<span className="grid gap-1 text-label">
						{section.columns.slice(0, MEASURES_AT_A_GLANCE).map((column) => (
							<span key={column.id} className="flex min-w-0 justify-between gap-3">
								<span className="truncate text-text-muted">{text(column.label)}</span>
								<span className="shrink-0 font-medium tabular-nums">
									<PublishedAnswer column={column} value={totals.values[column.id]} />
								</span>
							</span>
						))}
					</span>
				) : null}
			</button>
		</li>
	);
}
