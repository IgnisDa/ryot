import type {
	PublicationMode,
	PublicationPageReference,
} from "@ryot-io/contract/modules/publications/schemas";
import { PublicationId } from "@ryot-io/contract/schema/brands";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	paginationItems,
	useRyotInfiniteQuery,
	useRyotMutation,
} from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Card,
	DestructiveConfirmation,
	EmptyState,
	Field,
	LoadMoreButton,
	Notice,
	Select,
	StatusMessage,
	TextArea,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { kernelPublicationVisitorParameters } from "@ryot-io/ryotql-recipes/publication-browse";
import type { PublicationSummary } from "@ryot-io/ryotql-recipes/publications";
import { nextPageCursor } from "@ryot-io/ryotql/paging";
import { jsonValueEquals } from "@ryot-io/ts-utils/json";
import { Effect } from "effect";
import { useRef, useState } from "react";

import type { AuthenticatedApiError } from "#/api/authenticated";
import type { ServerOrigin } from "#/api/origin";

import { PublicationDetailsFields } from "./details-fields";
import { publicationFailureText, PublicationLinks } from "./links";
import { PublicationModeField } from "./mode-field";
import { usePublicationPreview } from "./preview";
import {
	createPublicationMutation,
	publicationCommandMutation,
	PUBLICATIONS_PAGE_SIZE,
	publicationsQuery,
} from "./service";
import { PublicationHeader } from "./status";

const initialCursor: string | undefined = undefined;

export function PublicationsManager(props: {
	readonly disabled: boolean;
	readonly serverUrl: ServerOrigin;
	readonly catalog: PluginClientCatalog;
}) {
	const t = useT();
	const [editing, setEditing] = useState<null | "new" | PublicationSummary>(null);
	const query = useRyotInfiniteQuery(
		publicationsQuery,
		{ limit: PUBLICATIONS_PAGE_SIZE },
		{
			initialPageParam: initialCursor,
			getNextPageParam: nextPageCursor,
			getPageInput: (input, after: string | undefined) => ({ ...input, after }),
		},
	);
	const publications = paginationItems(
		query.pages,
		(page) => page.items,
		(publication) => publication.id,
	);

	if (editing !== null) {
		return (
			<PublicationEditor
				catalog={props.catalog}
				disabled={props.disabled}
				onDone={() => setEditing(null)}
				publication={editing === "new" ? null : editing}
			/>
		);
	}

	return (
		<div className="grid gap-4">
			<p className="text-body text-text-muted">
				{t(kernelMessage("client.publications.manager.intro"))}
			</p>
			<div>
				<Button disabled={props.disabled} onClick={() => setEditing("new")}>
					{t(kernelMessage("client.publications.manager.new"))}
				</Button>
			</div>
			{query.isError && publications.length === 0 ? (
				<StatusMessage
					tone="error"
					action={{ onClick: query.refetch, label: t(kernelMessage("common.action.try-again")) }}
				>
					{t(kernelMessage("client.publications.manager.load-failed"))}
				</StatusMessage>
			) : null}
			{!query.isPending && !query.isError && publications.length === 0 ? (
				<EmptyState
					title={t(kernelMessage("client.publications.manager.empty.title"))}
					description={t(kernelMessage("client.publications.manager.empty.description"))}
				/>
			) : null}
			{publications.map((publication) => (
				<PublicationCard
					key={publication.id}
					disabled={props.disabled}
					publication={publication}
					serverUrl={props.serverUrl}
					onEdit={() => setEditing(publication)}
				/>
			))}
			{query.data?.pageInfo.hasMore === true && (
				<LoadMoreButton
					onClick={query.fetchNextPage}
					disabled={query.isFetchingNextPage}
					isFetchingNextPage={query.isFetchingNextPage}
				/>
			)}
		</div>
	);
}

function PublicationEditor(props: {
	readonly disabled: boolean;
	readonly onDone: () => void;
	readonly catalog: PluginClientCatalog;
	readonly publication: null | PublicationSummary;
}) {
	const t = useT();
	const plugins = props.catalog
		.filter((entry) => entry.hasRootRoute)
		.map((entry) => ({
			label: t(entry.name),
			value: `plugin:${entry.pluginId}`,
			page: {
				path: "/",
				scope: entry.scope,
				kind: "plugin-route",
				packageId: entry.packageId,
			} satisfies PublicationPageReference,
		}));
	const initial = props.publication?.definition.page;
	const [selected, setSelected] = useState(() => {
		if (initial?.kind === "plugin-route") {
			return plugins.find(({ page }) => jsonValueEquals(page, initial))?.value ?? "current";
		}
		return initial?.kind === "kernel" ? "kernel" : "";
	});
	const plugin = plugins.find(({ value }) => value === selected);
	const unlistedRoute =
		initial?.kind === "plugin-route" && !plugins.some(({ page }) => jsonValueEquals(page, initial));
	let content = (
		<Button variant="ghost" onClick={props.onDone}>
			{t(kernelMessage("common.action.cancel"))}
		</Button>
	);
	if (
		(selected === "kernel" && initial?.kind === "kernel") ||
		(selected === "current" && initial?.kind === "plugin-route")
	) {
		content = <PublicationEditorForm key={selected} {...props} page={initial} />;
	} else if (plugin !== undefined) {
		content = <PublicationEditorForm key={selected} {...props} page={plugin.page} />;
	}

	return (
		<Card className="grid gap-4">
			<Select
				value={selected}
				onChange={setSelected}
				disabled={props.disabled}
				label={t(kernelMessage("client.publications.manager.screen"))}
				placeholder={t(kernelMessage("client.publications.manager.choose-screen"))}
				choices={[
					...(initial?.kind === "kernel"
						? [
								{
									value: "kernel",
									label: t(kernelMessage("client.publications.manager.kernel-page")),
								},
							]
						: []),
					...(unlistedRoute
						? [
								{
									value: "current",
									label: t(kernelMessage("client.publications.manager.current-screen")),
								},
							]
						: []),
					...plugins.map(({ label, value }) => ({ label, value })),
				]}
			/>
			<p className="text-body text-text-muted">
				{t(kernelMessage("client.publications.manager.screen-help"))}
			</p>
			{content}
		</Card>
	);
}

function PublicationEditorForm(props: {
	readonly disabled: boolean;
	readonly onDone: () => void;
	readonly publication: null | PublicationSummary;
	readonly page: PublicationSummary["definition"]["page"];
}) {
	const t = useT();
	const create = useRyotMutation(createPublicationMutation);
	const command = useRyotMutation(publicationCommandMutation);
	const [title, setTitle] = useState(props.publication?.title ?? "");
	const [description, setDescription] = useState(props.publication?.description ?? "");
	const [showOwnerName, setShowOwnerName] = useState(props.publication?.showOwnerName ?? false);
	const [mode, setMode] = useState<PublicationMode>(props.publication?.definition.mode ?? "live");
	const [error, setError] = useState<null | string>(null);
	const current = props.publication?.definition;
	const samePage = current && jsonValueEquals(props.page, current.page) ? current : undefined;
	let visitorParameters = mode === "live" ? (samePage?.visitorParameters ?? []) : [];
	if (props.page.kind === "kernel") {
		visitorParameters = kernelPublicationVisitorParameters(mode);
	}
	const save = () => {
		const details = {
			mode,
			title,
			showOwnerName,
			page: props.page,
			visitorParameters,
			arguments: samePage?.arguments ?? {},
			icon: props.publication?.icon ?? "file-text",
			description: description.trim() === "" ? null : description,
		};
		const effect: Effect.Effect<unknown, AuthenticatedApiError> =
			props.publication === null
				? create.mutateEffect(details)
				: command.mutateEffect({
						action: "republish",
						request: { payload: { ...details, publicationId: props.publication.id } },
					});
		setError(null);
		void Effect.runPromise(
			effect.pipe(
				Effect.match({
					onSuccess: () => props.onDone(),
					onFailure: (failure) => setError(publicationFailureText(t, failure)),
				}),
			),
		);
	};
	return (
		<form
			className="grid gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				save();
			}}
		>
			<PublicationDetailsFields
				title={title}
				onTitleChange={setTitle}
				showOwnerName={showOwnerName}
				onShowOwnerNameChange={setShowOwnerName}
			>
				<Field optional label={t(kernelMessage("client.publications.details.description"))}>
					{(control) => (
						<TextArea
							{...control}
							rows={2}
							value={description}
							onChange={(event) => setDescription(event.target.value)}
						/>
					)}
				</Field>
			</PublicationDetailsFields>
			<PublicationModeField value={mode} onChange={setMode} />
			{error === null ? null : <Notice tone="danger">{error}</Notice>}
			<div className="flex gap-2">
				<Button type="submit" disabled={props.disabled || create.isPending || command.isPending}>
					{t(
						props.publication === null
							? kernelMessage("client.publications.manager.publish")
							: kernelMessage("client.publications.manager.save-republish"),
					)}
				</Button>
				<Button type="button" variant="ghost" onClick={props.onDone}>
					{t(kernelMessage("common.action.cancel"))}
				</Button>
			</div>
		</form>
	);
}

function PublicationCard(props: {
	readonly disabled: boolean;
	readonly onEdit: () => void;
	readonly serverUrl: ServerOrigin;
	readonly publication: PublicationSummary;
}) {
	const t = useT();
	const { publication } = props;
	const command = useRyotMutation(publicationCommandMutation);
	const preview = usePublicationPreview();
	const [confirming, setConfirming] = useState<null | "delete" | "revoke">(null);
	const confirmTrigger = useRef<null | HTMLButtonElement>(null);
	const active = publication.revokedAt === null;
	const payload = { publicationId: PublicationId.make(publication.id) };
	const confirm = (action: "delete" | "revoke", trigger: HTMLButtonElement) => {
		confirmTrigger.current = trigger;
		setConfirming(action);
	};
	const closeConfirmation = () => {
		command.reset();
		setConfirming(null);
	};
	const confirmation =
		confirming === "revoke"
			? {
					title: t(kernelMessage("client.publications.manager.stop-title")),
					detail: t(kernelMessage("client.publications.manager.stop-detail")),
					pendingLabel: t(kernelMessage("client.publications.manager.stopping")),
					actionLabel: t(kernelMessage("client.publications.manager.stop-sharing")),
				}
			: {
					pendingLabel: t(kernelMessage("common.status.deleting")),
					title: t(kernelMessage("client.publications.manager.delete-title")),
					detail: t(kernelMessage("client.publications.manager.delete-detail")),
					actionLabel: t(kernelMessage("client.publications.manager.delete-action")),
				};
	return (
		<Card className="grid gap-4" id={`publication-${publication.id}`}>
			<PublicationHeader heading="h2" publication={publication} />
			{publication.definition.mode === "snapshot" && (
				<p className="text-body text-text-muted">
					{t(kernelMessage("client.publications.manager.snapshot-summary"))}
				</p>
			)}
			{publication.description === null ? null : (
				<p className="text-body text-text-muted">{publication.description}</p>
			)}
			{active && (
				<PublicationLinks
					disabled={props.disabled}
					publication={publication}
					serverUrl={props.serverUrl}
				/>
			)}
			<div className="flex flex-wrap gap-2 border-t border-border pt-4">
				{active && (
					<>
						<Button
							size="sm"
							variant="secondary"
							disabled={preview.isPending}
							onClick={() => preview.open(publication.id)}
						>
							<AppIcon name="eye" />
							{t(kernelMessage("client.publications.manager.preview"))}
						</Button>
						<Button
							size="sm"
							variant="secondary"
							disabled={props.disabled || command.isPending}
							onClick={() =>
								void Effect.runPromise(
									command
										.mutateEffect({
											action: "republish",
											request: {
												payload: {
													...publication.definition,
													icon: publication.icon,
													title: publication.title,
													publicationId: publication.id,
													description: publication.description,
													showOwnerName: publication.showOwnerName,
												},
											},
										})
										.pipe(Effect.ignore),
								)
							}
						>
							{t(kernelMessage("common.action.refresh"))}
						</Button>
						<Button size="sm" variant="secondary" onClick={props.onEdit} disabled={props.disabled}>
							{t(kernelMessage("client.publications.manager.edit"))}
						</Button>
						<Button
							size="sm"
							variant="dangerGhost"
							disabled={props.disabled}
							onClick={(event) => confirm("revoke", event.currentTarget)}
						>
							{t(kernelMessage("client.publications.manager.stop-sharing"))}
						</Button>
					</>
				)}
				<Button
					size="sm"
					variant="dangerGhost"
					disabled={props.disabled}
					onClick={(event) => confirm("delete", event.currentTarget)}
				>
					{t(kernelMessage("common.action.delete"))}
				</Button>
			</div>
			{command.error === null || confirming !== null ? null : (
				<Notice tone="danger">{publicationFailureText(t, command.error)}</Notice>
			)}
			{confirming === null ? null : (
				<DestructiveConfirmation
					{...confirmation}
					onClose={closeConfirmation}
					triggerRef={confirmTrigger}
					pending={command.isPending}
					errorMessage={
						command.error === null ? undefined : publicationFailureText(t, command.error)
					}
					onConfirm={() =>
						void Effect.runPromise(
							command
								.mutateEffect({ action: confirming, request: { payload } })
								.pipe(
									Effect.match({
										onFailure: () => undefined,
										onSuccess: () => setConfirming(null),
									}),
								),
						)
					}
				/>
			)}
		</Card>
	);
}
