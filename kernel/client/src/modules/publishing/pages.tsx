import type {
	PageDraft,
	SharedPageSummary,
	ShareSources,
	StartPage,
} from "@ryot-io/contract/modules/publishing/schemas";
import type { EntityId } from "@ryot-io/contract/schema/brands";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	Badge,
	Button,
	DestructiveConfirmation,
	MenuButton,
	ScreenBarButton,
	Skeleton,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Link, useNavigate } from "@tanstack/react-router";
import { Effect } from "effect";
import { useState } from "react";

import { EntityPickerModal } from "#/modules/provider-add/modal";
import { AppScreen } from "#/modules/shell/app-screen";
import { LoadErrorState } from "#/modules/ui/load-error-state";

import { SharingFailure } from "./controls";
import { accentStyle } from "./page";
import { itemSchema, SectionPicker } from "./picker";
import { Artwork } from "./sections";
import {
	copyPageLinkMutation,
	createPageMutation,
	duplicateMutation,
	openPageMutation,
	pagesQuery,
	removePageMutation,
	sharingMessage,
	sourcesQuery,
	startMutation,
} from "./service";

const THUMBNAIL_ITEMS = 4;

type StartingPoint = ShareSources["startingPoints"][number];

const audienceNames = {
	link: kernelMessage("client.shared-pages.audience.link"),
	public: kernelMessage("client.shared-pages.audience.public"),
	private: kernelMessage("client.shared-pages.audience.private"),
} as const;

const blankPage: PageDraft = { title: "", sections: [], byline: true, accent: "default" };

const settle = <A,>(effect: Effect.Effect<A, unknown>, then: (value: A) => void) =>
	void Effect.runPromise(
		effect.pipe(Effect.match({ onSuccess: then, onFailure: () => undefined })),
	);

type Choosing =
	{ readonly kind: "list" } | { readonly kind: "item"; readonly point: StartingPoint };

export function SharedPagesScreen() {
	const t = useT();
	const navigate = useNavigate();
	const pages = useRyotQuery(pagesQuery);
	const sources = useRyotQuery(sourcesQuery);
	const start = useRyotMutation(startMutation);
	const create = useRyotMutation(createPageMutation);
	const remove = useRyotMutation(removePageMutation);
	const [failure, setFailure] = useState<unknown>(null);
	const [choosing, setChoosing] = useState<null | Choosing>(null);
	const [deleting, setDeleting] = useState<null | SharedPageSummary>(null);
	const busy = start.isPending || create.isPending;
	const { data } = pages;

	const edit = (draft: PageDraft) =>
		settle(create.mutateEffect({ draft }), ({ page: id }) => {
			void navigate({ params: { id }, to: "/shared-pages/$id" });
		});
	const begin = (from: typeof StartPage.Type) => settle(start.mutateEffect(from), edit);
	const choose = (point: StartingPoint, entityId?: EntityId) =>
		point.choose && entityId === undefined
			? setChoosing({ point, kind: "item" })
			: begin({
					kind: "starting-point",
					reference: point.reference,
					...(entityId === undefined ? {} : { entityId }),
				});
	const label = t(kernelMessage("client.shared-pages.new"));
	const points = sources.data?.startingPoints ?? [];
	const lists = sources.data?.lists ?? [];
	const item = choosing?.kind === "item" ? choosing.point : undefined;

	return (
		<AppScreen
			title={t(kernelMessage("client.shared-pages.title"))}
			actions={
				<Button loading={create.isPending} onClick={() => edit(blankPage)}>
					<AppIcon name="plus" />
					{label}
				</Button>
			}
			barActions={
				<ScreenBarButton label={label} disabled={busy} onClick={() => edit(blankPage)}>
					<AppIcon size="lg" name="plus" />
				</ScreenBarButton>
			}
		>
			<div className="grid min-w-0 gap-10 pb-10">
				<SharingFailure error={start.error ?? create.error ?? failure} />
				{data === undefined && pages.isError ? (
					<LoadErrorState
						onRetry={pages.refetch}
						title={t(kernelMessage("client.shared-pages.load-failed"))}
						detail={t(
							sharingMessage(pages.error, kernelMessage("client.shared-pages.load-failed-detail")),
						)}
					/>
				) : null}
				{data === undefined && !pages.isError ? (
					<div
						role="status"
						className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3"
						aria-label={t(kernelMessage("common.status.loading"))}
					>
						<Skeleton className="aspect-3/2 rounded-lg" />
						<Skeleton className="aspect-3/2 rounded-lg" />
					</div>
				) : null}
				{data?.pages.length === 0 ? (
					<p className="max-w-prose text-heading font-normal">
						{t(kernelMessage("client.shared-pages.empty"))}
					</p>
				) : null}
				{data && data.pages.length > 0 ? (
					<ul className="grid min-w-0 gap-x-6 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
						{data.pages.map((page) => (
							<PageTile
								page={page}
								key={page.page}
								origin={data.origin}
								onFailure={setFailure}
								onDelete={() => setDeleting(page)}
							/>
						))}
					</ul>
				) : null}
				{data && lists.length + points.length > 0 ? (
					<section className="grid min-w-0 gap-4">
						<h2 className="text-heading font-semibold">
							{t(kernelMessage("client.shared-pages.start-from"))}
						</h2>
						<ul className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">
							{lists.length > 0 ? (
								<StartOption
									icon="list"
									busy={busy}
									onPick={() => setChoosing({ kind: "list" })}
									title={t(kernelMessage("client.shared-pages.start-list"))}
									description={t(kernelMessage("client.shared-pages.start-list-detail"))}
								/>
							) : null}
							{points.map((point) => (
								<StartOption
									busy={busy}
									icon={point.icon}
									onPick={() => choose(point)}
									key={JSON.stringify(point.reference)}
									title={formatDisplayText(t, point.title)}
									description={formatDisplayText(t, point.description)}
								/>
							))}
						</ul>
					</section>
				) : null}
			</div>
			{choosing?.kind === "list" ? (
				<SectionPicker
					only="lists"
					sections={[]}
					onClose={() => setChoosing(null)}
					onPick={({ name, section: { heading: _heading, ...section } }) => {
						setChoosing(null);
						edit({ ...blankPage, title: name, sections: [section] });
					}}
				/>
			) : null}
			{item?.choose ? (
				<EntityPickerModal
					schema={itemSchema(item.choose)}
					onClose={() => setChoosing(null)}
					onCreate={(href) => void navigate({ href })}
					onComplete={(outcome) => {
						const entityId = outcome.kind === "selected" ? outcome.entityIds.at(0) : undefined;
						setChoosing(null);
						if (entityId !== undefined) {
							choose(item, entityId);
						}
					}}
				/>
			) : null}
			{deleting === null ? null : (
				<DestructiveConfirmation
					pending={remove.isPending}
					onClose={() => setDeleting(null)}
					actionLabel={t(kernelMessage("common.action.delete"))}
					errorMessage={remove.error ? t(sharingMessage(remove.error)) : undefined}
					onConfirm={() =>
						settle(remove.mutateEffect({ page: deleting.page }), () => setDeleting(null))
					}
					title={t(
						kernelMessage("client.shared-pages.delete-title", {
							name: deleting.title || t(kernelMessage("client.shared-pages.untitled")),
						}),
					)}
					detail={t(
						deleting.audience === "private"
							? kernelMessage("client.shared-pages.delete-draft-detail")
							: kernelMessage("client.shared-pages.delete-detail"),
					)}
				/>
			)}
		</AppScreen>
	);
}

function PageBadge({ page }: { readonly page: SharedPageSummary }) {
	const t = useT();
	if (page.attention) {
		return <Badge variant="warning">{t(kernelMessage("client.shared-pages.attention"))}</Badge>;
	}
	if (page.draft) {
		return <Badge variant="neutral">{t(kernelMessage("client.shared-pages.draft"))}</Badge>;
	}
	return page.changed ? (
		<Badge variant="neutral">{t(kernelMessage("client.shared-pages.changed"))}</Badge>
	) : null;
}

/** What the page looks like: its cover, or the first things on it. */
function Thumbnail({ page }: { readonly page: SharedPageSummary }) {
	const shown = page.items
		.slice(0, THUMBNAIL_ITEMS)
		.map(({ name, image }, index) => ({ name, image, values: {}, key: String(index) }));
	return (
		<div
			aria-hidden="true"
			style={accentStyle(page.accent)}
			className="aspect-3/2 w-full overflow-hidden rounded-lg border border-border bg-brand-soft"
		>
			{page.cover === null ? (
				<div className="flex h-full items-end gap-2 px-4 pt-6">
					{shown.map((item) => (
						<Artwork
							item={item}
							key={item.key}
							className="aspect-2/3 min-w-0 flex-1 rounded-t-md"
						/>
					))}
				</div>
			) : (
				<img alt="" src={page.cover} className="size-full object-cover" />
			)}
		</div>
	);
}

function StartOption({
	icon,
	busy,
	title,
	onPick,
	description,
}: {
	readonly title: Text;
	readonly icon: string;
	readonly busy: boolean;
	readonly description: Text;
	readonly onPick: () => void;
}) {
	return (
		<li className="min-w-0">
			<button
				type="button"
				disabled={busy}
				onClick={onPick}
				className="flex h-full w-full min-w-0 items-start gap-3.5 rounded-lg border border-border p-4 text-left hover:border-border-emphasis hover:bg-hover disabled:opacity-50"
			>
				<AppIcon size="lg" name={icon} className="mt-0.5 shrink-0 text-brand-text" />
				<span className="grid min-w-0 gap-0.5">
					<span className="font-semibold break-words">{title}</span>
					<span className="text-label text-text-muted">{description}</span>
				</span>
			</button>
		</li>
	);
}

function PageTile({
	page,
	origin,
	onDelete,
	onFailure,
}: {
	readonly origin: string;
	readonly onDelete: () => void;
	readonly page: SharedPageSummary;
	readonly onFailure: (error: unknown) => void;
}) {
	const t = useT();
	const navigate = useNavigate();
	const open = useRyotMutation(openPageMutation);
	const copy = useRyotMutation(copyPageLinkMutation);
	const duplicate = useRyotMutation(duplicateMutation);
	const format = useFormatters().dateTime({ dateStyle: "medium" });
	const title = page.title || t(kernelMessage("client.shared-pages.untitled"));
	const shared = page.audience !== "private";
	const run = <A,>(effect: Effect.Effect<A, unknown>, then: (value: A) => void = () => undefined) =>
		void Effect.runPromise(effect.pipe(Effect.match({ onFailure, onSuccess: then })));
	return (
		<li className="grid min-w-0 content-start gap-3">
			<Link
				to="/shared-pages/$id"
				params={{ id: page.page }}
				className="group grid min-w-0 gap-3 rounded-lg"
			>
				<Thumbnail page={page} />
				<span className="truncate font-semibold group-hover:text-brand-text">{title}</span>
			</Link>
			<div className="-mt-2 flex min-w-0 items-start gap-2">
				<div className="grid min-w-0 flex-1 justify-items-start gap-1 text-label text-text-muted">
					<span>{t(audienceNames[page.audience])}</span>
					{shared && page.openedAt !== null ? (
						<span>
							{t(
								kernelMessage("client.shared-pages.opened", {
									time: format.format(new Date(page.openedAt)),
								}),
							)}
						</span>
					) : null}
					<PageBadge page={page} />
				</div>
				<MenuButton
					label={t(kernelMessage("client.shared-pages.actions-for", { name: title }))}
					items={[
						...(shared
							? [
									{
										key: "open",
										icon: "external-link",
										label: t(kernelMessage("client.shared-pages.open")),
										onSelect: () => run(open.mutateEffect({ page, origin })),
									},
									{
										key: "copy",
										icon: "link",
										label: t(kernelMessage("client.shared-page.copy-link")),
										onSelect: () => run(copy.mutateEffect({ page, origin })),
									},
								]
							: []),
						{
							icon: "copy",
							key: "duplicate",
							label: t(kernelMessage("client.shared-pages.duplicate")),
							onSelect: () =>
								run(
									duplicate.mutateEffect({ page: page.page }),
									({ page: id }) => void navigate({ params: { id }, to: "/shared-pages/$id" }),
								),
						},
						{
							key: "delete",
							icon: "trash-2",
							destructive: true,
							onSelect: onDelete,
							label: t(kernelMessage("common.action.delete")),
						},
					]}
				/>
			</div>
		</li>
	);
}
