import {
	MAX_PAGE_SECTIONS,
	MAX_TITLE_LENGTH,
	type PageDraft,
	type PageSection,
	type PublishedContent,
	type PublishedSection,
	type SectionPreview,
	type SharedPageSummary,
} from "@ryot-io/contract/modules/publishing/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	ActiveScreenContext,
	useRyotMutation,
	useRyotSchedule,
} from "@ryot-io/plugin-client-sdk/react";
import {
	Badge,
	Button,
	Dialog,
	entitlementActionLabel,
	EntitlementNotice,
	FileButton,
	IconButton,
	MenuButton,
	Notice,
	SegmentedControl,
	Skeleton,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { Effect } from "effect";
import {
	Fragment,
	type ReactNode,
	useEffect,
	useEffectEvent,
	useState,
	useSyncExternalStore,
} from "react";

import { useEntitlement } from "#/modules/entitlements/context";
import { usePageTitle } from "#/modules/navigation/page-title";
import { mainContentProps } from "#/modules/navigation/skip-link";
import { useScreenLeadingControl } from "#/modules/shell/app-screen";
import { useEdge, useShellChrome } from "#/modules/shell/authenticated-shell-context";
import { SheetModal } from "#/modules/ui/sheet-modal";

import { FirstAudience, PageAccess, type SharedAudience } from "./access";
import { SharingFailure } from "./controls";
import {
	createDraftSession,
	type DraftSession,
	inserted,
	isSaved,
	moved,
	newSectionId,
} from "./draft";
import { accentStyle, Byline, PageContent, PageCover } from "./page";
import { type Picked, SectionPicker } from "./picker";
import { SectionContent } from "./sections";
import {
	createPageMutation,
	publishMutation,
	reloadPageMutation,
	saveMutation,
	sharingCode,
	sharingMessage,
} from "./service";
import { PageSettings, PHOTO_TYPES, SectionSettings, usePhotoUpload } from "./settings";
import { usedHandle, usePreview } from "./share";

export type EditorSearch = {
	/** Where the next section goes. */
	readonly add?: number | undefined;
	/** The selected section, or `page` for the settings of the whole page. */
	readonly section?: string | undefined;
	/** The section whose replacement is being picked. */
	readonly replace?: string | undefined;
	readonly view?: "access" | undefined | "visitor";
};

/** Each panel is part of the address, so going back closes it before leaving the page. */
type EditorPanels = EditorSearch & {
	readonly close: () => void;
	readonly open: (search: EditorSearch) => void;
	/** Shows another panel in place of the open one. */
	readonly swap: (search: EditorSearch) => void;
};

const PAGE_SETTINGS = "page";

const kindNames = {
	item: kernelMessage("client.shared-pages.kind.item"),
	link: kernelMessage("client.shared-pages.kind.link"),
	list: kernelMessage("client.shared-pages.kind.list"),
	text: kernelMessage("client.shared-pages.kind.text"),
	entry: kernelMessage("client.shared-pages.kind.entry"),
	photo: kernelMessage("client.shared-pages.kind.photo"),
	numbers: kernelMessage("client.shared-pages.kind.numbers"),
} as const;

const useSectionName = (previews: readonly SectionPreview[]) => {
	const t = useT();
	return (section: PageSection) => {
		const name = previews.find(({ id }) => id === section.id)?.name;
		if (section.heading) {
			return section.heading;
		}
		return name ? formatDisplayText(t, name) : t(kindNames[section.kind]);
	};
};

const plainField =
	"block w-full resize-none rounded-md bg-transparent outline-none field-sizing-content placeholder:text-text-muted focus-visible:ring-2 focus-visible:ring-focus";

function SectionState({
	section,
	preview,
	onRemove,
	onReplace,
}: {
	readonly section: PageSection;
	readonly onRemove: () => void;
	readonly onReplace: () => void;
	readonly preview: undefined | SectionPreview;
}) {
	const t = useT();
	if (preview?.state === "missing") {
		return (
			<Notice tone="warning" title={t(kernelMessage("client.shared-pages.missing"))}>
				<div className="mt-2 flex flex-wrap gap-2">
					<Button size="sm" variant="secondary" onClick={onReplace}>
						{t(kernelMessage("client.shared-pages.choose-other"))}
					</Button>
					<Button size="sm" variant="ghost" onClick={onRemove}>
						{t(kernelMessage("common.action.delete"))}
					</Button>
				</div>
			</Notice>
		);
	}
	if (preview?.state === "pro") {
		return <EntitlementNotice entitlement="pro" />;
	}
	if (section.kind === "text" && !section.body && !section.heading) {
		return <p className="text-text-muted">{t(kernelMessage("client.shared-pages.empty-text"))}</p>;
	}
	return preview?.state === "empty" ? (
		<p className="text-text-muted">{t(kernelMessage("client.shared-pages.empty-section"))}</p>
	) : null;
}

/** The top of the page, edited where visitors will read it. */
function EditableHeader({
	cover,
	draft,
	byline,
	onEdit,
}: {
	readonly draft: PageDraft;
	readonly cover: null | string;
	readonly byline: null | string;
	readonly onEdit: (draft: PageDraft, typing?: boolean) => void;
}) {
	const t = useT();
	const pro = useEntitlement("pro");
	const { error, upload, uploading } = usePhotoUpload();
	const pick = (file: File) => upload(file, (image) => onEdit({ ...draft, cover: image }));
	return (
		<header className="grid min-w-0 gap-4">
			{draft.cover !== undefined && cover === null ? (
				<Skeleton className="aspect-5/2 rounded-xl @3xl:aspect-3/1" />
			) : null}
			{draft.cover !== undefined && cover !== null ? <PageCover url={cover} /> : null}
			<div className="flex flex-wrap gap-2">
				<FileButton
					size="sm"
					onPick={pick}
					variant="secondary"
					loading={uploading}
					accept={PHOTO_TYPES}
				>
					<AppIcon name="image" />
					{draft.cover === undefined
						? entitlementActionLabel(
								t,
								t(kernelMessage("client.shared-pages.add-cover")),
								"pro",
								pro,
							)
						: t(kernelMessage("client.shared-pages.change-cover"))}
				</FileButton>
				{draft.cover === undefined ? null : (
					<Button
						size="sm"
						variant="ghost"
						onClick={() => {
							const { cover: _cover, ...rest } = draft;
							onEdit(rest);
						}}
					>
						{t(kernelMessage("client.shared-pages.remove-cover"))}
					</Button>
				)}
			</div>
			<SharingFailure error={error} />
			<div className="grid min-w-0 gap-2">
				<textarea
					rows={1}
					value={draft.title}
					maxLength={MAX_TITLE_LENGTH}
					placeholder={t(kernelMessage("client.shared-pages.untitled"))}
					aria-label={t(kernelMessage("client.shared-pages.page-title"))}
					className={clsx(plainField, "text-title font-bold text-brand-text @2xl:text-display")}
					onChange={(event) =>
						onEdit({ ...draft, title: event.currentTarget.value.replaceAll("\n", " ") }, true)
					}
				/>
				{byline === null ? null : <Byline name={byline} />}
				<textarea
					rows={1}
					maxLength={4000}
					value={draft.introduction ?? ""}
					aria-label={t(kernelMessage("client.shared-pages.introduction"))}
					placeholder={t(kernelMessage("client.shared-pages.introduction-hint"))}
					className={clsx(plainField, "mt-2 max-w-prose text-heading leading-relaxed font-normal")}
					onChange={(event) => onEdit({ ...draft, introduction: event.currentTarget.value }, true)}
				/>
			</div>
		</header>
	);
}

/** The previewed section with the words the owner is typing. */
const reworded = (
	{ body: _body, heading: _heading, ...content }: PublishedSection,
	{ body, heading }: PageSection,
): PublishedSection => ({ ...content, ...(body ? { body } : {}), ...(heading ? { heading } : {}) });

type Removed = { readonly index: number; readonly section: PageSection };

/** Edits a page in place. Every change is saved, and visitors see nothing until it is published. */
export function PageEditor({
	page,
	pages,
	panels,
	origin,
	summary,
	onCreated,
}: {
	readonly origin: string;
	readonly panels: EditorPanels;
	readonly onCreated?: (page: string) => void;
	readonly pages: readonly SharedPageSummary[];
	/** Missing until a new page is saved. */
	readonly summary: undefined | SharedPageSummary;
	readonly page: Parameters<typeof createDraftSession>[0]["page"];
}) {
	const t = useT();
	const edge = useEdge();
	const chrome = useShellChrome();
	const pro = useEntitlement("pro");
	const leading = useScreenLeadingControl("/shared-pages");
	const { state, session } = useSession(page);
	const { draft, settled, page: pageId } = state;
	const created = useEffectEvent((saved: string) => onCreated?.(saved));
	useEffect(() => {
		if (pageId !== undefined) {
			created(pageId);
		}
	}, [pageId]);
	const { shown, error, digest, refetch } = usePreview(settled);
	const publish = useRyotMutation(publishMutation);
	const reload = useRyotMutation(reloadPageMutation);
	const [removed, setRemoved] = useState<null | Removed>(null);
	/** Publishing waits until what is on screen is saved and previewed. */
	const [publishing, setPublishing] = useState(false);
	const [progress, setProgress] = useState<null | {
		readonly done: number;
		readonly total: number;
	}>(null);
	const previews = shown?.sections ?? [];
	const sectionName = useSectionName(previews);
	const shared = summary !== undefined && summary.audience !== "private";
	const [firstAudience, setFirstAudience] = useState<SharedAudience>("link");
	/** A blank page has nothing to share yet. */
	const started = pageId !== undefined || !isSaved(state);
	const changed = shared && (summary.changed || state.edited || !isSaved(state));
	const stale = sharingCode(state.error) === "stale";
	const title = draft.title || t(kernelMessage("client.shared-pages.untitled"));
	usePageTitle(title);

	const edit = (next: PageDraft, typing = false) => {
		setRemoved(null);
		if (publish.error) {
			publish.reset();
		}
		session.edit(next, typing);
	};
	const setSections = (sections: readonly PageSection[]) => edit({ ...draft, sections });
	const move = (from: number, to: number) => setSections(moved(draft.sections, from, to));
	const change = (section: PageSection, typing = false) =>
		edit(
			{
				...draft,
				sections: draft.sections.map((current) => (current.id === section.id ? section : current)),
			},
			typing,
		);
	const remove = (index: number) => {
		const section = draft.sections.at(index);
		if (section) {
			if (panels.section === section.id) {
				panels.close();
			}
			setSections(draft.sections.filter(({ id }) => id !== section.id));
			setRemoved({ index, section });
		}
	};
	const undo = () => {
		if (removed) {
			setSections(inserted(draft.sections, removed.index, removed.section));
		}
	};
	const pick = ({ name, section }: Picked) => {
		const current = draft.sections.find(({ id }) => id === panels.replace);
		if (current) {
			const replacement = {
				...section,
				...(current.body ? { body: current.body } : {}),
				...(current.heading ? { heading: current.heading } : {}),
			};
			setSections(
				draft.sections.map((existing) => (existing === current ? replacement : existing)),
			);
		} else {
			const opening = draft.title === "" && draft.sections.length === 0;
			const { heading, ...rest } = section;
			edit({
				...draft,
				...(opening ? { title: name } : {}),
				sections: inserted(
					draft.sections,
					panels.add ?? draft.sections.length,
					opening || !heading ? rest : section,
				),
			});
		}
		panels.swap({ section: section.id });
	};

	const ready =
		!state.saving && state.saved === settled && state.error === null && digest !== undefined;
	const failed = state.error !== null || error !== null;
	if (publishing && failed) {
		setPublishing(false);
	}
	if (shared && firstAudience !== "link" && panels.view !== "access") {
		setFirstAudience("link");
	}
	const finish = useEffectEvent((due: boolean) => {
		if (!due || pageId === undefined || digest === undefined || publish.isPending) {
			return;
		}
		const first = !shared;
		void Effect.runPromise(
			publish
				.mutateEffect({ digest, page: pageId, onProgress: setProgress, revision: state.revision })
				.pipe(
					Effect.match({
						onFailure: refetch,
						onSuccess: () => {
							session.published();
							if (first) {
								panels.swap({ view: "access" });
							}
						},
					}),
					Effect.ensuring(
						Effect.sync(() => {
							setProgress(null);
							setPublishing(false);
						}),
					),
				),
		);
	});
	const due = publishing && ready;
	useEffect(() => finish(due), [due]);

	const load = (saved: string) =>
		void Effect.runPromise(
			reload
				.mutateEffect(saved)
				.pipe(Effect.match({ onFailure: () => undefined, onSuccess: session.replace })),
		);
	const startPublishing = () => {
		publish.reset();
		session.flush();
		setPublishing(true);
	};

	const blocked = !pro && shown?.requiresPro === true;
	const full = draft.sections.length >= MAX_PAGE_SECTIONS;
	const selected = draft.sections.find(({ id }) => id === panels.section);
	const selectedPreview = previews.find(({ id }) => id === selected?.id);
	const openSection = (section: string) =>
		panels.section === undefined ? panels.open({ section }) : panels.swap({ section });
	const select = (section: string) => {
		openSection(section);
		document.querySelector(`#${CSS.escape(section)}`)?.scrollIntoView({ block: "nearest" });
	};
	const settings = selected ? (
		<SectionSettings
			key={selected.id}
			onChange={change}
			section={selected}
			preview={selectedPreview}
		/>
	) : (
		<PageSettings
			draft={draft}
			onMove={move}
			onEdit={edit}
			onSelect={select}
			sectionName={sectionName}
		/>
	);
	const audience = t(
		{
			link: kernelMessage("client.shared-pages.audience.link"),
			public: kernelMessage("client.shared-pages.audience.public"),
			private: kernelMessage("client.shared-pages.audience.private"),
		}[summary?.audience ?? "private"],
	);
	const visitor = t(kernelMessage("client.shared-pages.as-visitor"));

	let status: ReactNode =
		state.page === undefined ? null : t(kernelMessage("client.shared-pages.saved"));
	if (progress) {
		status = t(kernelMessage("client.shared-pages.preparing", progress));
	} else if (state.saving || !isSaved(state)) {
		status = t(kernelMessage("common.status.saving"));
	}

	return (
		<ActiveScreenContext.Provider value={true}>
			<main
				{...mainContentProps}
				style={{ paddingTop: chrome.safeAreaTop }}
				className="flex h-full min-h-0 flex-col bg-bg"
			>
				<h1 className="sr-only">{title}</h1>
				<div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-2 py-2 md:px-5">
					{leading}
					<div className="flex min-w-0 flex-1 items-center gap-3">
						{state.error === null ? (
							<span role="status" className="truncate text-label text-text-muted">
								{status}
							</span>
						) : null}
						{changed && !edge.compact ? (
							<Badge variant="neutral">{t(kernelMessage("client.shared-pages.changed"))}</Badge>
						) : null}
					</div>
					{edge.compact ? (
						<MenuButton
							trigger="bar"
							label={t(kernelMessage("client.shared-pages.page-actions"))}
							items={[
								{
									key: "visitor",
									label: visitor,
									icon: "monitor",
									onSelect: () => panels.open({ view: "visitor" }),
								},
								{
									key: "settings",
									icon: "sliders-horizontal",
									onSelect: () => panels.open({ section: PAGE_SETTINGS }),
									label: t(kernelMessage("client.shared-pages.page-settings")),
								},
								...(shared
									? [
											{
												key: "access",
												icon: "share",
												label: t(kernelMessage("client.shared-pages.audience")),
												onSelect: () => panels.open({ view: "access" as const }),
											},
										]
									: []),
							]}
						/>
					) : (
						<>
							<Button variant="ghost" onClick={() => panels.open({ view: "visitor" })}>
								{visitor}
							</Button>
							{shared ? (
								<Button
									variant="secondary"
									onClick={() => panels.open({ view: "access" })}
									aria-label={t(kernelMessage("client.shared-pages.audience-now", { audience }))}
								>
									<AppIcon name={summary.audience === "public" ? "globe" : "link"} />
									{audience}
								</Button>
							) : null}
						</>
					)}
					<Button
						loading={publishing}
						disabled={blocked || stale || (shared ? !changed : !started)}
						onClick={shared ? startPublishing : () => panels.open({ view: "access" })}
					>
						{t(
							shared
								? kernelMessage("client.shared-pages.publish")
								: kernelMessage("common.action.share"),
						)}
					</Button>
				</div>
				<div className="flex min-h-0 flex-1">
					<div className="min-w-0 flex-1 overflow-y-auto">
						<div className="mx-auto grid w-full max-w-5xl gap-4 px-5 pt-6 pb-24 sm:px-10">
							{state.error === null ? null : (
								<Notice
									tone="danger"
									title={t(
										stale
											? sharingMessage(state.error)
											: kernelMessage("client.shared-pages.save-failed"),
									)}
								>
									<Button
										size="sm"
										className="mt-2"
										variant="secondary"
										loading={reload.isPending}
										onClick={stale && pageId !== undefined ? () => load(pageId) : session.flush}
									>
										{t(
											stale
												? kernelMessage("client.shared-pages.load-newer")
												: kernelMessage("common.action.try-again"),
										)}
									</Button>
								</Notice>
							)}
							<SharingFailure error={publish.error ?? reload.error ?? error} />
							{blocked ? (
								<EntitlementNotice
									entitlement="pro"
									detail={t(kernelMessage("error.publishing.pro"))}
								/>
							) : null}
							{summary?.attention ? (
								<Notice tone="warning" title={t(kernelMessage("client.shared-pages.attention"))}>
									{t(kernelMessage("client.shared-pages.attention-detail"))}
								</Notice>
							) : null}
							<div
								style={accentStyle(draft.accent)}
								className="@container grid min-w-0 content-start"
							>
								<EditableHeader
									draft={draft}
									onEdit={edit}
									cover={shown?.content.cover ?? null}
									byline={draft.byline ? (shown?.content.byline ?? null) : null}
								/>
								{draft.sections.map((section, index) => {
									const name = sectionName(section);
									return (
										<Fragment key={section.id}>
											{removed?.index === index ? <Undo onUndo={undo} /> : null}
											{full ? (
												<div className="h-10" />
											) : (
												<InsertPoint name={name} onAdd={() => panels.open({ add: index })} />
											)}
											<EditableSection
												name={name}
												title={title}
												section={section}
												isFirst={index === 0}
												compact={edge.compact}
												onRemove={() => remove(index)}
												selected={section.id === panels.section}
												onSelect={() => openSection(section.id)}
												isLast={index === draft.sections.length - 1}
												onMove={(offset) => move(index, index + offset)}
												preview={previews.find(({ id }) => id === section.id)}
												onReplace={() => panels.open({ replace: section.id })}
												content={shown?.content.sections.find(({ id }) => id === section.id)}
												onDuplicate={
													full
														? undefined
														: () =>
																setSections(
																	inserted(draft.sections, index + 1, {
																		...section,
																		id: newSectionId(draft.sections),
																	}),
																)
												}
											/>
										</Fragment>
									);
								})}
								{removed && removed.index >= draft.sections.length ? <Undo onUndo={undo} /> : null}
								{full ? (
									<p className="mt-8 text-label text-text-muted">
										{t(kernelMessage("client.shared-pages.full", { count: MAX_PAGE_SECTIONS }))}
									</p>
								) : (
									<Button
										width="full"
										className="mt-8"
										variant="outline"
										onClick={() => panels.open({ add: draft.sections.length })}
									>
										<AppIcon name="plus" />
										{t(kernelMessage("client.shared-pages.add-section"))}
									</Button>
								)}
							</div>
						</div>
					</div>
					{edge.compact ? null : (
						<aside
							className="w-80 shrink-0 overflow-y-auto border-l border-border bg-bg p-5"
							aria-label={
								selected
									? sectionName(selected)
									: t(kernelMessage("client.shared-pages.page-settings"))
							}
						>
							<div className="mb-5 flex items-center gap-2">
								<h2 className="min-w-0 flex-1 truncate text-heading font-semibold">
									{selected
										? sectionName(selected)
										: t(kernelMessage("client.shared-pages.page-settings"))}
								</h2>
								{selected ? (
									<IconButton
										onClick={panels.close}
										label={t(kernelMessage("common.action.close"))}
									>
										<AppIcon name="x" />
									</IconButton>
								) : null}
							</div>
							{settings}
						</aside>
					)}
				</div>
			</main>
			{edge.compact && (selected || panels.section === PAGE_SETTINGS) ? (
				<Dialog
					onClose={panels.close}
					closeLabel={t(kernelMessage("common.action.close"))}
					title={
						selected
							? t(
									kernelMessage("client.shared-pages.edit-section", {
										name: sectionName(selected),
									}),
								)
							: t(kernelMessage("client.shared-pages.page-settings"))
					}
				>
					{settings}
				</Dialog>
			) : null}
			{panels.add !== undefined || panels.replace !== undefined ? (
				<SectionPicker
					onPick={pick}
					onClose={panels.close}
					sections={removed ? [...draft.sections, removed.section] : draft.sections}
				/>
			) : null}
			{panels.view === "visitor" ? (
				<VisitorView
					onClose={panels.close}
					content={shown && { ...shown.content, title: settled.title }}
				/>
			) : null}
			{panels.view === "access" && shared ? (
				<Dialog
					size="lg"
					onClose={panels.close}
					closeLabel={t(kernelMessage("common.action.close"))}
					title={t(kernelMessage("client.shared-pages.share", { name: title }))}
				>
					<PageAccess
						page={summary}
						origin={origin}
						onPrivate={panels.close}
						suggested={usedHandle(pages)}
						addressFirst={firstAudience === "public" && summary.audience === "link"}
					/>
				</Dialog>
			) : null}
			{panels.view === "access" && !shared && started ? (
				<Dialog
					onClose={panels.close}
					dismissible={!publishing}
					closeLabel={t(kernelMessage("common.action.close"))}
					title={t(kernelMessage("client.shared-pages.share", { name: title }))}
					footer={
						<Button loading={publishing} onClick={startPublishing} disabled={blocked || stale}>
							{t(kernelMessage("client.shared-pages.publish-first"))}
						</Button>
					}
				>
					<div className="grid gap-4">
						<h3 className="text-label font-semibold">
							{t(kernelMessage("client.shared-pages.audience"))}
						</h3>
						<FirstAudience value={firstAudience} onChange={setFirstAudience} />
						<SharingFailure error={publish.error ?? state.error ?? error} />
					</div>
				</Dialog>
			) : null}
		</ActiveScreenContext.Provider>
	);
}

function Undo({ onUndo }: { readonly onUndo: () => void }) {
	const t = useT();
	return (
		<Notice
			tone="info"
			className="mt-6"
			action={
				<Button size="sm" onClick={onUndo} variant="secondary">
					{t(kernelMessage("common.action.undo"))}
				</Button>
			}
		>
			{t(kernelMessage("client.shared-pages.deleted-section"))}
		</Notice>
	);
}

function InsertPoint({ name, onAdd }: { readonly name: string; readonly onAdd: () => void }) {
	const t = useT();
	return (
		<div className="flex h-10 items-center justify-center opacity-0 transition-opacity duration-100 focus-within:opacity-100 hover:opacity-100 motion-reduce:transition-none pointer-coarse:opacity-100">
			<IconButton
				onClick={onAdd}
				label={t(kernelMessage("client.shared-pages.add-before", { name }))}
			>
				<AppIcon name="plus" />
			</IconButton>
		</div>
	);
}

function useSession(page: Parameters<typeof createDraftSession>[0]["page"]) {
	const schedule = useRyotSchedule();
	const save = useRyotMutation(saveMutation);
	const create = useRyotMutation(createPageMutation);
	const [session] = useState<DraftSession>(() =>
		createDraftSession({
			page,
			schedule,
			save: (input) =>
				input.page === undefined ? create.mutateEffect(input) : save.mutateEffect(input),
		}),
	);
	const state = useSyncExternalStore(session.subscribe, session.current);
	useEffect(() => {
		const saveHidden = () => {
			if (document.visibilityState === "hidden") {
				session.flush();
			}
		};
		document.addEventListener("visibilitychange", saveHidden);
		return () => {
			document.removeEventListener("visibilitychange", saveHidden);
			session.flush();
		};
	}, [session]);
	return { state, session };
}

function VisitorView({
	content,
	onClose,
}: {
	readonly onClose: () => void;
	readonly content: undefined | PublishedContent;
}) {
	const t = useT();
	const edge = useEdge();
	const [width, setWidth] = useState<"phone" | "desktop">(edge.compact ? "phone" : "desktop");
	const phone = width === "phone";
	return (
		<SheetModal
			size="full"
			onClose={onClose}
			label={t(kernelMessage("client.shared-pages.as-visitor"))}
		>
			<header className="flex items-center gap-3 border-b border-border py-2 pr-2 pl-5">
				<h2 className="min-w-0 flex-1 truncate text-heading font-semibold">
					{t(kernelMessage("client.shared-pages.as-visitor"))}
				</h2>
				{edge.compact ? null : (
					<SegmentedControl
						value={width}
						onChange={setWidth}
						label={t(kernelMessage("client.shared-pages.screen"))}
						options={(["desktop", "phone"] as const).map((value) => {
							const label = t(
								value === "phone"
									? kernelMessage("client.shared-pages.screen.phone")
									: kernelMessage("client.shared-pages.screen.desktop"),
							);
							return { label, value, content: label };
						})}
					/>
				)}
				<IconButton onClick={onClose} label={t(kernelMessage("common.action.close"))}>
					<AppIcon name="x" />
				</IconButton>
			</header>
			<div className="min-h-0 flex-1 overflow-y-auto bg-bg">
				<div
					className={clsx(
						"mx-auto min-h-full w-full px-5 py-8",
						phone ? "max-w-sm md:border-x md:border-border" : "max-w-5xl sm:px-10 sm:py-12",
					)}
				>
					{content ? (
						<PageContent compact={phone} content={content} />
					) : (
						<Skeleton className="h-64 rounded-lg" />
					)}
				</div>
			</div>
		</SheetModal>
	);
}

/** One section as visitors see it. Choosing it opens its settings. */
function EditableSection({
	name,
	title,
	isLast,
	onMove,
	compact,
	content,
	isFirst,
	preview,
	section,
	onRemove,
	onSelect,
	selected,
	onReplace,
	onDuplicate,
}: {
	readonly name: string;
	readonly title: string;
	readonly isLast: boolean;
	readonly compact: boolean;
	readonly isFirst: boolean;
	readonly selected: boolean;
	readonly section: PageSection;
	readonly onRemove: () => void;
	readonly onSelect: () => void;
	readonly onReplace: () => void;
	readonly onMove: (offset: 1 | -1) => void;
	readonly preview: undefined | SectionPreview;
	readonly onDuplicate: undefined | (() => void);
	readonly content: undefined | PublishedSection;
}) {
	const t = useT();
	const state = (
		<SectionState section={section} preview={preview} onRemove={onRemove} onReplace={onReplace} />
	);
	const settled = preview?.state === "missing" || preview?.state === "pro";
	return (
		<section
			id={section.id}
			aria-label={name}
			className={clsx(
				"group relative -mx-3 min-w-0 scroll-my-6 rounded-lg px-3 pt-12 pb-4 sm:-mx-5 sm:px-5",
				selected ? "ring-2 ring-focus" : "hover:ring-1 hover:ring-border-emphasis",
			)}
		>
			<div className="absolute inset-x-2 top-1.5 z-10 flex items-center justify-end gap-0.5 sm:inset-x-4">
				<Button
					size="sm"
					variant="ghost"
					onClick={onSelect}
					aria-pressed={selected}
					className="mr-auto -ml-1.5 min-w-0"
					aria-label={t(kernelMessage("client.shared-pages.edit-section", { name }))}
				>
					<AppIcon name="pencil" />
					{t(kernelMessage("client.shared-pages.edit"))}
				</Button>
				<IconButton
					disabled={isFirst}
					onClick={() => onMove(-1)}
					label={t(kernelMessage("client.shared-pages.move-up", { name }))}
				>
					<AppIcon name="arrow-up" />
				</IconButton>
				<IconButton
					disabled={isLast}
					onClick={() => onMove(1)}
					label={t(kernelMessage("client.shared-pages.move-down", { name }))}
				>
					<AppIcon name="arrow-down" />
				</IconButton>
				<MenuButton
					label={t(kernelMessage("client.shared-pages.section-actions", { name }))}
					items={[
						...(onDuplicate
							? [
									{
										icon: "copy",
										key: "duplicate",
										onSelect: onDuplicate,
										label: t(kernelMessage("client.shared-pages.duplicate")),
									},
								]
							: []),
						{
							key: "delete",
							icon: "trash-2",
							destructive: true,
							onSelect: onRemove,
							label: t(kernelMessage("common.action.delete")),
						},
					]}
				/>
			</div>
			{settled ? (
				state
			) : (
				<div className="relative grid min-w-0 gap-4">
					{content ? (
						<div inert className="min-w-0">
							<SectionContent
								title={title}
								compact={compact}
								section={reworded(content, section)}
							/>
						</div>
					) : (
						<Skeleton className="h-40 rounded-lg" />
					)}
					{state}
					<button
						tabIndex={-1}
						type="button"
						aria-hidden="true"
						onClick={onSelect}
						className="absolute inset-0"
					/>
				</div>
			)}
		</section>
	);
}
