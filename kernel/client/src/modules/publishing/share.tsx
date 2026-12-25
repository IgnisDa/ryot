import {
	itemFields,
	type PageDraft,
	type PageSection,
	type PublishedContent,
	type SharedPageSummary,
	type SharePreview,
	shareSubject,
	type ShareTarget,
} from "@ryot-io/contract/modules/publishing/schemas";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { ShareOutcome, ShareRequest } from "@ryot-io/plugin-client-contract";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	Badge,
	Button,
	EntitlementNotice,
	IconButton,
	Skeleton,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { useNavigate } from "@tanstack/react-router";
import { Effect } from "effect";
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";

import { useEntitlement } from "#/modules/entitlements/context";
import { useIsDesktop } from "#/modules/shell/breakpoint";
import { useHostScreenSession } from "#/modules/ui/host-screen-session";
import { SheetFooter, SheetModal } from "#/modules/ui/sheet-modal";

import { PageAccess } from "./access";
import { IncludedFields, KeepUpdated, LeftOut, SharingFailure } from "./controls";
import { PageContent } from "./page";
import {
	createPageMutation,
	openPageMutation,
	pagesQuery,
	previewQuery,
	publishMutation,
	saveMutation,
	startMutation,
} from "./service";

const isShared = ({ audience }: SharedPageSummary) => audience !== "private";

/** The latest preview, kept on screen while a newer one loads. */
export function usePreview(draft: PageDraft) {
	const query = useRyotQuery(previewQuery, draft);
	const [shown, setShown] = useState(query.data);
	if (query.data !== undefined && query.data !== shown) {
		setShown(query.data);
	}
	return {
		shown,
		error: query.error,
		refetch: query.refetch,
		/** Set once the preview matches the draft, which publishing requires. */
		digest: query.isSuccess && !query.isFetching ? query.data?.digest : undefined,
	};
}

/** The name the owner already publishes under, for their next public page. */
export const usedHandle = (pages: readonly SharedPageSummary[]) =>
	pages.find(({ address }) => address !== null)?.address?.handle ?? "";

function WindowFrame({
	title,
	footer,
	onClose,
	children,
}: {
	readonly title: string;
	readonly footer?: ReactNode;
	readonly children: ReactNode;
	readonly onClose: () => void;
}) {
	const t = useT();
	return (
		<>
			<header className="flex items-center gap-3 border-b border-border py-2 pr-2 pl-5">
				<h2 className="min-w-0 flex-1 truncate text-heading font-semibold">{title}</h2>
				<IconButton onClick={onClose} label={t(kernelMessage("common.action.close"))}>
					<AppIcon name="x" />
				</IconButton>
			</header>
			{children}
			{footer ? <SheetFooter>{footer}</SheetFooter> : null}
		</>
	);
}

const Loading = () => {
	const t = useT();
	return (
		<div
			role="status"
			className="grid gap-4 p-5"
			aria-label={t(kernelMessage("common.status.loading"))}
		>
			<Skeleton className="h-8 w-1/2 rounded-md" />
			<Skeleton className="h-64 rounded-lg" />
		</div>
	);
};

type Includes = Extract<PageSection, { readonly include: unknown }>;

function Preview({ content }: { readonly content: undefined | PublishedContent }) {
	const t = useT();
	const compact = !useIsDesktop();
	return (
		<section
			aria-label={t(kernelMessage("client.shared-pages.preview"))}
			className="max-h-[45dvh] min-w-0 shrink-0 overflow-y-auto border-b border-border bg-bg p-5 md:max-h-none md:border-r md:border-b-0 md:p-8"
		>
			{content ? <PageContent content={content} compact={compact} /> : <Loading />}
		</section>
	);
}
const includes = (section: PageSection): section is Includes => "include" in section;

const showsImages = (include: readonly string[]) =>
	include.includes(itemFields.cover) || include.includes(itemFields.photo);

/** A list becomes a gallery while it has images to show. */
const withInclude = (section: Includes, include: readonly string[]) => {
	const images = showsImages(include);
	return section.kind === "list" && images !== showsImages(section.include)
		? { include, show: images ? ("gallery" as const) : ("list" as const) }
		: { include };
};

type View =
	| { readonly kind: "new" }
	| { readonly kind: "found" }
	| { readonly kind: "page"; readonly page: string; readonly fresh: boolean };

export function useShareScreen() {
	const navigate = useNavigate();
	const [shared, setShared] = useState(false);
	const host = useHostScreenSession<ShareRequest, ShareOutcome>(
		{ kind: "cancelled" },
		{ onOpen: () => setShared(false) },
	);
	const { session } = host;
	const close = () => session?.complete({ kind: shared ? "shared" : "cancelled" });
	return {
		onShare: host.open,
		open: session !== null,
		screen:
			session === null ? null : (
				<ShareWindow
					onClose={close}
					target={session.request.target}
					onShared={() => setShared(true)}
					onCustomize={(page) => {
						close();
						void navigate({ params: { id: page }, to: "/shared-pages/$id" });
					}}
				/>
			),
	};
}

/** Shares what the person is looking at, without leaving it. */
export function ShareWindow({
	target,
	onClose,
	onShared,
	onCustomize,
}: {
	readonly target: ShareTarget;
	readonly onClose: () => void;
	readonly onShared?: () => void;
	readonly onCustomize: (page: string) => void;
}) {
	const t = useT();
	const pro = useEntitlement("pro");
	const all = useRyotQuery(pagesQuery);
	const start = useRyotMutation(startMutation);
	const [view, setView] = useState<View>({ kind: "found" });
	const { data } = all;
	const subject = shareSubject(target);
	const about = data?.pages.filter((page) => page.subject === subject) ?? [];
	const only = about.at(0);
	const others = pro ? [] : (data?.pages.filter(isShared) ?? []);
	const creates =
		view.kind === "new" || (view.kind === "found" && data !== undefined && about.length === 0);
	const limited = creates && others.length > 0;
	const suggest = useEffectEvent(() => start.mutate({ target, kind: "target" }));
	useEffect(() => {
		if (creates && !limited) {
			suggest();
		}
	}, [creates, limited]);

	const body = () => {
		if (data === undefined) {
			return (
				<WindowFrame onClose={onClose} title={t(kernelMessage("common.action.share"))}>
					{all.isError ? (
						<div className="p-5">
							<SharingFailure error={all.error} />
						</div>
					) : (
						<Loading />
					)}
				</WindowFrame>
			);
		}
		const picked = (page: string, fresh: boolean) => {
			const found = data.pages.find((candidate) => candidate.page === page);
			return found ? (
				<SharedPage
					page={found}
					fresh={fresh}
					onClose={onClose}
					pages={data.pages}
					origin={data.origin}
					onCustomize={onCustomize}
				/>
			) : (
				<WindowFrame onClose={onClose} title={t(kernelMessage("common.action.share"))}>
					<Loading />
				</WindowFrame>
			);
		};
		if (view.kind === "page") {
			return picked(view.page, view.fresh);
		}
		if (limited) {
			return (
				<PageChoice
					pages={others}
					onClose={onClose}
					title={t(kernelMessage("client.shared-pages.limit-title"))}
					onPick={({ page }) => setView({ page, kind: "page", fresh: false })}
					detail={
						<div className="grid gap-4">
							<p>{t(kernelMessage("client.shared-pages.limit-detail"))}</p>
							<EntitlementNotice
								entitlement="pro"
								detail={t(kernelMessage("client.shared-pages.limit-pro"))}
							/>
						</div>
					}
				/>
			);
		}
		if (!creates) {
			return about.length === 1 && only && isShared(only) ? (
				picked(only.page, false)
			) : (
				<PageChoice
					pages={about}
					onClose={onClose}
					onNew={() => setView({ kind: "new" })}
					title={t(kernelMessage("client.shared-pages.existing"))}
					onPick={(page) =>
						isShared(page)
							? setView({ kind: "page", fresh: false, page: page.page })
							: onCustomize(page.page)
					}
				/>
			);
		}
		return start.data ? (
			<NewShare
				onClose={onClose}
				start={start.data}
				onCustomize={onCustomize}
				onShared={(page) => {
					setView({ page, fresh: true, kind: "page" });
					onShared?.();
				}}
			/>
		) : (
			<WindowFrame onClose={onClose} title={t(kernelMessage("common.action.share"))}>
				{start.error ? (
					<div className="p-5">
						<SharingFailure error={start.error} />
					</div>
				) : (
					<Loading />
				)}
			</WindowFrame>
		);
	};
	return (
		<SheetModal
			onClose={onClose}
			size={creates && !limited ? "lg" : "md"}
			label={t(kernelMessage("common.action.share"))}
		>
			{body()}
		</SheetModal>
	);
}

function ProOption({
	draft,
	preview,
	onChange,
}: {
	readonly draft: PageDraft;
	readonly onChange: (draft: PageDraft) => void;
	readonly preview: Pick<SharePreview, "requiresPro">;
}) {
	const t = useT();
	const pro = useEntitlement("pro");
	const section = draft.sections.at(0);
	if (pro || !preview.requiresPro || !section) {
		return null;
	}
	const filtered = section.kind === "list" && section.filter !== undefined;
	return (
		<EntitlementNotice
			entitlement="pro"
			detail={t(
				filtered
					? kernelMessage("client.shared-pages.pro-filter")
					: kernelMessage("error.publishing.pro"),
			)}
			action={
				filtered ? (
					<Button
						size="sm"
						variant="secondary"
						onClick={() => {
							const { filter: _filter, ...whole } = section;
							onChange({ ...draft, sections: [whole] });
						}}
					>
						{t(kernelMessage("client.shared-pages.share-all"))}
					</Button>
				) : undefined
			}
		/>
	);
}

function SharedPage({
	page,
	fresh,
	pages,
	origin,
	onClose,
	onCustomize,
}: {
	readonly origin: string;
	/** The link was created in this window. */
	readonly fresh: boolean;
	readonly onClose: () => void;
	readonly page: SharedPageSummary;
	readonly onCustomize: (page: string) => void;
	readonly pages: readonly SharedPageSummary[];
}) {
	const t = useT();
	const open = useRyotMutation(openPageMutation);
	return (
		<WindowFrame
			onClose={onClose}
			title={page.title}
			footer={
				<>
					<Button variant="secondary" onClick={() => onCustomize(page.page)}>
						{t(kernelMessage("client.shared-pages.customize"))}
					</Button>
					{isShared(page) ? (
						<Button loading={open.isPending} onClick={() => open.mutate({ page, origin })}>
							{t(kernelMessage("client.shared-pages.open"))}
						</Button>
					) : null}
				</>
			}
		>
			<div className="grid min-h-0 flex-1 content-start gap-6 overflow-y-auto p-5">
				{fresh && isShared(page) ? (
					<StatusMessage tone="success">
						{t(kernelMessage("client.shared-pages.link-created"))}
					</StatusMessage>
				) : null}
				<SharingFailure error={open.error} />
				{isShared(page) ? (
					<PageAccess page={page} origin={origin} suggested={usedHandle(pages)} />
				) : (
					<p>{t(kernelMessage("client.shared-pages.now-private"))}</p>
				)}
			</div>
		</WindowFrame>
	);
}

function PageChoice({
	pages,
	title,
	onNew,
	detail,
	onPick,
	onClose,
}: {
	readonly title: Text;
	readonly detail?: ReactNode;
	readonly onNew?: () => void;
	readonly onClose: () => void;
	readonly pages: readonly SharedPageSummary[];
	readonly onPick: (page: SharedPageSummary) => void;
}) {
	const t = useT();
	const row =
		"flex w-full min-w-0 items-center gap-3 px-5 py-3.5 text-left hover:bg-hover pointer-coarse:min-h-12";
	return (
		<WindowFrame title={title} onClose={onClose}>
			<div className="min-h-0 flex-1 overflow-y-auto">
				{detail ? <div className="p-5">{detail}</div> : null}
				<ul className="divide-y divide-border border-b border-border">
					{pages.map((page) => (
						<li key={page.page}>
							<button type="button" className={row} onClick={() => onPick(page)}>
								<span className="min-w-0 flex-1 truncate font-medium">
									{page.title || t(kernelMessage("client.shared-pages.untitled"))}
								</span>
								{isShared(page) ? null : (
									<Badge variant="neutral">{t(kernelMessage("client.shared-pages.draft"))}</Badge>
								)}
								<AppIcon name="chevron-right" className="shrink-0 text-text-muted" />
							</button>
						</li>
					))}
					{onNew ? (
						<li>
							<button type="button" className={row} onClick={onNew}>
								<AppIcon name="plus" className="shrink-0 text-text-muted" />
								<span className="font-medium">{t(kernelMessage("client.shared-pages.new"))}</span>
							</button>
						</li>
					) : null}
				</ul>
			</div>
		</WindowFrame>
	);
}

/** Shows the page before it has a link, with the choices that matter most. */
function NewShare({
	start,
	onClose,
	onShared,
	onCustomize,
}: {
	readonly start: PageDraft;
	readonly onClose: () => void;
	readonly onShared: (page: string) => void;
	readonly onCustomize: (page: string) => void;
}) {
	const t = useT();
	const pro = useEntitlement("pro");
	const [draft, setDraft] = useState(start);
	const { shown, error, digest, refetch } = usePreview(draft);
	const save = useRyotMutation(saveMutation);
	const create = useRyotMutation(createPageMutation);
	const publish = useRyotMutation(publishMutation);
	const [saved, setSaved] = useState<null | { readonly page: string; readonly revision: number }>(
		null,
	);
	const [progress, setProgress] = useState<null | {
		readonly done: number;
		readonly total: number;
	}>(null);
	const section = draft.sections.at(0);
	const described = shown?.sections[0];
	if (!section) {
		return null;
	}
	const change = (next: Partial<PageSection>) =>
		setDraft({ ...draft, sections: [Object.assign({}, section, next)] });
	const busy = save.isPending || publish.isPending;
	const share = () => {
		if (digest === undefined) {
			return;
		}
		const input = saved ? { id: saved.page, revision: saved.revision } : undefined;
		void Effect.runPromise(
			save.mutateEffect(input ? { draft, page: input } : { draft }).pipe(
				Effect.tap((result) => Effect.sync(() => setSaved(result))),
				Effect.tap((result) =>
					publish.mutateEffect({ ...result, digest, onProgress: setProgress }),
				),
				Effect.match({
					onSuccess: ({ page }) => onShared(page),
					onFailure: () => {
						setProgress(null);
						refetch();
					},
				}),
			),
		);
	};
	const customize = () =>
		void Effect.runPromise(
			create
				.mutateEffect(
					saved ? { draft, page: { id: saved.page, revision: saved.revision } } : { draft },
				)
				.pipe(
					Effect.match({ onFailure: () => undefined, onSuccess: ({ page }) => onCustomize(page) }),
				),
		);
	const blocked = !pro && shown?.requiresPro === true;
	return (
		<WindowFrame
			onClose={onClose}
			title={t(kernelMessage("client.shared-pages.share", { name: draft.title }))}
			footer={
				<>
					<Button
						disabled={busy}
						variant="secondary"
						onClick={customize}
						loading={create.isPending}
					>
						{t(kernelMessage("client.shared-pages.customize"))}
					</Button>
					<Button
						loading={busy}
						onClick={share}
						disabled={digest === undefined || blocked || described?.state !== "ready"}
					>
						{t(kernelMessage("client.shared-pages.create-link"))}
					</Button>
				</>
			}
		>
			<div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:grid md:grid-cols-[minmax(0,1fr)_20rem] md:overflow-hidden">
				<Preview content={shown?.content} />
				<div className="grid min-w-0 content-start gap-6 p-5 md:overflow-y-auto">
					<SharingFailure error={publish.error ?? save.error ?? create.error ?? error} />
					{shown ? <ProOption draft={draft} preview={shown} onChange={setDraft} /> : null}
					{described && includes(section) ? (
						<>
							<IncludedFields
								fields={described.fields}
								include={section.include}
								one={section.kind !== "list"}
								onChange={(include) => change(withInclude(section, include))}
								byline={{
									checked: draft.byline,
									onChange: (byline) => setDraft({ ...draft, byline }),
								}}
							/>
							<LeftOut preview={described} />
						</>
					) : null}
					{described ? (
						<div className="border-y border-border">
							<KeepUpdated section={section} onChange={(keepUpdated) => change({ keepUpdated })} />
						</div>
					) : null}
					<p className="text-label text-text-muted">
						{t(kernelMessage("client.shared-pages.who-link"))}
					</p>
					{progress ? (
						<p role="status" className="text-label text-text-muted">
							{t(kernelMessage("client.shared-pages.preparing", progress))}
						</p>
					) : null}
				</div>
			</div>
		</WindowFrame>
	);
}
