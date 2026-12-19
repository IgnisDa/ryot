import type { ContractPayload, ContractSuccess } from "@ryot-io/contract/client";
import {
	hasAutomaticSections,
	PublicAddress,
	publicPath,
	type SharedPageSummary,
	type ShareRequest,
	type ShareSource,
	SharingError,
} from "@ryot-io/contract/modules/publishing/schemas";
import { EntityId } from "@ryot-io/contract/schema/brands";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Dialog,
	IconButton,
	MenuButton,
	RowGroup,
	Select,
	Skeleton,
	StatusMessage,
	SwitchRow,
	TextArea,
	TextField,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect, Schema } from "effect";
import { useState } from "react";

import { AuthenticatedApiError } from "#/api/authenticated";
import { CollectionPicker } from "#/modules/collections/collection-picker";
import { selectionHaptic } from "#/modules/device/haptics";
import { shareOrCopy } from "#/modules/device/share";
import { useEntitlement } from "#/modules/entitlements/context";
import { isNativePlatform } from "#/modules/navigation/native-navigation";

import { PageContent } from "./content";
import {
	addressMutation,
	datasetQuery,
	entryOptionsQuery,
	linkMutation,
	pagesQuery,
	prepareMutation,
	recordsQuery,
	updateNowMutation,
	withdrawMutation,
} from "./service";

type Part = NonNullable<ShareRequest["sections"]>[number];
type Withdrawal = ContractPayload<"publishing", "withdraw">;
type Option = ContractSuccess<"publishing", "dataset">[number];
function Failure({ error }: { readonly error: null | Error }) {
	const t = useT();
	return error ? (
		<StatusMessage tone="error">
			{t(
				error instanceof AuthenticatedApiError && error.cause instanceof SharingError
					? error.cause.reason
					: kernelMessage("error.publishing.unavailable"),
			)}
		</StatusMessage>
	) : null;
}
function ComparePage({ page }: { readonly page: string }) {
	const current = useRyotMutation(prepareMutation);
	const t = useT();
	return (
		<div>
			<Button
				variant="secondary"
				loading={current.isPending}
				onClick={() => current.mutate({ page })}
			>
				{t(kernelMessage("client.publishing.compare"))}
			</Button>
			<Failure error={current.error} />
			{current.data?.readOnly ? (
				<Dialog
					size="lg"
					onClose={() => current.reset()}
					closeLabel={t(kernelMessage("common.action.close"))}
					title={t(kernelMessage("client.publishing.current"))}
				>
					<PageContent content={current.data.content} />
				</Dialog>
			) : null}
		</div>
	);
}
function LinkTimes({
	openedAt,
	expiresAt,
}: {
	readonly openedAt: null | string;
	readonly expiresAt?: null | string;
}) {
	const t = useT();
	const format = useFormatters().dateTime({ timeStyle: "short", dateStyle: "medium" });
	return (
		<>
			{openedAt ? (
				<time dateTime={openedAt} className="block text-label text-text-muted">
					{t(
						kernelMessage("client.publishing.opened", { time: format.format(new Date(openedAt)) }),
					)}
				</time>
			) : null}
			{expiresAt ? (
				<time dateTime={expiresAt} className="block text-label text-text-muted">
					{t(
						kernelMessage("client.publishing.expires", {
							time: format.format(new Date(expiresAt)),
						}),
					)}
				</time>
			) : null}
		</>
	);
}
function AnswerSelection({
	source,
	change,
	selection,
}: {
	readonly source: ShareSource;
	readonly selection: NonNullable<ShareRequest["entry"]>;
	readonly change: (value: NonNullable<ShareRequest["entry"]>) => void;
}) {
	const t = useT();
	const available = useRyotQuery(entryOptionsQuery, source);
	const descriptions = new Map([
		["photos", t(kernelMessage("client.trackers.kind.photos"))],
		["location", t(kernelMessage("client.trackers.kind.location"))],
	]);
	return (
		<>
			<Failure error={available.error} />
			<RowGroup>
				<SwitchRow
					checked={selection.name}
					onChange={(name) => change({ ...selection, name })}
					title={t(kernelMessage("client.trackers.item-name"))}
				/>
				<SwitchRow
					checked={selection.date}
					onChange={(date) => change({ ...selection, date })}
					title={t(kernelMessage("client.trackers.kind.date"))}
				/>
				{available.data?.map(({ id, name, kind }) => (
					<SwitchRow
						key={id}
						title={name}
						description={descriptions.get(kind)}
						checked={selection.fields.includes(id)}
						onChange={(checked) =>
							change({
								...selection,
								fields: checked
									? [...selection.fields, id]
									: selection.fields.filter((field) => field !== id),
							})
						}
					/>
				))}
			</RowGroup>
		</>
	);
}
function RecordPicker({
	option,
	choice,
	change,
}: {
	readonly option: Option;
	readonly choice: Part["record"];
	readonly change: (record: NonNullable<Part["record"]>) => void;
}) {
	const t = useT();
	const date = useFormatters().dateTime({ timeStyle: "short", dateStyle: "medium" });
	const available = useRyotQuery(recordsQuery, option.dataset);
	const row = available.data?.find((item) => item.id === choice?.id);
	return (
		<>
			<Failure error={available.error} />
			<Select
				searchable
				label={t(option.label)}
				value={choice?.id ?? ""}
				onChange={(id) => change({ id, text: false, percent: false })}
				choices={(available.data ?? []).map((item) => ({
					value: item.id,
					label: Text(item.name),
					hint: item.at ? Text(date.format(new Date(item.at))) : undefined,
				}))}
			/>
			{row && choice && (row.text || row.percent) ? (
				<RowGroup>
					{row.text && option.text ? (
						<SwitchRow
							checked={choice.text}
							title={t(option.text)}
							onChange={(text) => change({ ...choice, text })}
						/>
					) : null}
					{row.percent && option.percent ? (
						<SwitchRow
							checked={choice.percent}
							title={t(option.percent)}
							onChange={(percent) => change({ ...choice, percent })}
						/>
					) : null}
				</RowGroup>
			) : null}
		</>
	);
}
function Access({
	page,
	copy,
	close,
	revoke,
	origin,
	refresh,
}: {
	readonly origin: string;
	readonly close: () => void;
	readonly refresh: () => void;
	readonly page: SharedPageSummary;
	readonly revoke: (id: string) => void;
	readonly copy: (
		input: ContractPayload<"publishing", "copy"> | ContractPayload<"publishing", "addLink">,
	) => void;
}) {
	const t = useT();
	const pro = useEntitlement("pro");
	const update = useRyotMutation(addressMutation);
	const [label, setLabel] = useState("");
	const [expiry, setExpiry] = useState("");
	const [handle, setHandle] = useState(page.address?.handle ?? "");
	const [path, setPath] = useState(page.address?.path ?? "");
	const [indexed, setIndexed] = useState(page.address?.indexed ?? false);
	const [embed, setEmbed] = useState(page.address?.embed ?? false);
	const [show, setShow] = useState(Boolean(page.address));
	const [copied, setCopied] = useState(false);
	const address = { embed, handle, indexed, ...(path ? { path } : {}) };
	const valid = Schema.is(PublicAddress)(address);
	const save = (next: null | PublicAddress) =>
		void Effect.runPromise(
			update.mutateEffect({ address: next, page: page.page }).pipe(
				Effect.tap(() => Effect.sync(refresh)),
				Effect.ignore,
			),
		);
	const embedPath = page.address?.embed ? publicPath(page.address) : null;
	const url = page.address ? origin + publicPath(page.address) : null;
	return (
		<Dialog
			size="lg"
			onClose={close}
			title={t(kernelMessage("client.publishing.access"))}
			closeLabel={t(kernelMessage("common.action.close"))}
		>
			<div className="grid gap-5">
				<h2 className="text-heading font-semibold break-words">{page.title}</h2>
				{page.links.map((link) => (
					<div key={link.id} className="flex flex-wrap items-center gap-2">
						<div className="min-w-0 flex-1">
							<p className="font-medium break-words">{link.label}</p>
							<LinkTimes openedAt={link.openedAt} expiresAt={link.expiresAt} />
						</div>
						<Button variant="secondary" onClick={() => copy({ link: link.id, page: page.page })}>
							{t(kernelMessage("client.publishing.copy"))}
						</Button>
						<Button variant="ghost" onClick={() => revoke(link.id)}>
							{t(kernelMessage("client.publishing.revoke"))}
						</Button>
					</div>
				))}
				{pro ? (
					<div className="flex flex-wrap items-end gap-3">
						<label className="grid min-w-0 flex-1 basis-48 gap-2">
							{t(kernelMessage("client.publishing.label"))}
							<TextField value={label} maxLength={180} onChange={(e) => setLabel(e.target.value)} />
						</label>
						<label className="grid gap-2">
							{t(kernelMessage("client.publishing.expiry"))}
							<TextField type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
						</label>
						<Button
							disabled={!label.trim()}
							onClick={() =>
								copy({
									page: page.page,
									label: label.trim(),
									...(expiry ? { expiresAt: new Date(`${expiry}T23:59:59`).toISOString() } : {}),
								})
							}
						>
							{t(kernelMessage("client.publishing.create"))}
						</Button>
					</div>
				) : null}
				<div className="grid gap-4 border-t border-border pt-4">
					{url ? (
						<div className="flex flex-wrap items-center gap-3">
							<a
								href={url}
								target="_blank"
								rel="noreferrer"
								className="min-w-0 flex-1 break-all text-brand-text underline"
							>
								{url}
							</a>
							<Button variant="secondary" onClick={() => save(null)}>
								{t(kernelMessage("client.publishing.unlist"))}
							</Button>
							{embedPath ? (
								<Button
									variant="ghost"
									onClick={() =>
										void Effect.runPromise(
											shareOrCopy({
												text: `<iframe src="${origin}/embed${embedPath}" loading="lazy" referrerpolicy="no-referrer"></iframe>`,
											}).pipe(
												Effect.match({
													onSuccess: () => setCopied(true),
													onFailure: () => setCopied(false),
												}),
											),
										)
									}
								>
									<AppIcon name={copied ? "check" : "copy"} />
									{t(kernelMessage("client.publishing.copy-embed"))}
								</Button>
							) : null}
						</div>
					) : null}
					{pro && !page.address ? (
						<SwitchRow
							checked={show}
							onChange={setShow}
							title={t(kernelMessage("client.publishing.public"))}
						/>
					) : null}
					{show && pro ? (
						<>
							<p className="text-text-muted">{t(kernelMessage("client.publishing.public-hint"))}</p>
							<label className="grid gap-2">
								{t(kernelMessage("client.publishing.handle"))}
								<TextField
									value={handle}
									onChange={(e) => setHandle(e.target.value.toLowerCase())}
								/>
							</label>
							<label className="grid gap-2">
								{t(kernelMessage("client.publishing.path"))}
								<TextField value={path} onChange={(e) => setPath(e.target.value.toLowerCase())} />
							</label>
							{handle && !valid ? (
								<p role="alert">{t(kernelMessage("error.publishing.address"))}</p>
							) : null}
							<RowGroup>
								<SwitchRow
									checked={indexed}
									onChange={setIndexed}
									title={t(kernelMessage("client.publishing.index"))}
								/>
								<SwitchRow
									checked={embed}
									onChange={setEmbed}
									title={t(kernelMessage("client.publishing.embed"))}
								/>
							</RowGroup>
							<div className="flex flex-wrap items-center justify-between gap-2">
								{valid ? (
									<span className="text-label break-all">
										{origin}
										{publicPath(address)}
									</span>
								) : null}
								<Button disabled={!valid} loading={update.isPending} onClick={() => save(address)}>
									{t(
										page.address
											? kernelMessage("common.action.save")
											: kernelMessage("client.publishing.public"),
									)}
								</Button>
							</div>
						</>
					) : null}
				</div>
				<Failure error={update.error} />
			</div>
		</Dialog>
	);
}
function Editor({
	busy,
	close,
	error,
	source,
	publish,
	previous,
}: {
	readonly busy: boolean;
	readonly close: () => void;
	readonly source: ShareSource;
	readonly error: null | Error;
	readonly publish: (preparation: string) => void;
	readonly previous: undefined | SharedPageSummary;
}) {
	const t = useT();
	const prepare = useRyotMutation(prepareMutation);
	const datasets = useRyotQuery(datasetQuery, undefined);
	const [entry, setEntry] = useState<NonNullable<ShareRequest["entry"]>>(
		previous?.entry ?? { fields: [], name: false, date: false },
	);
	const blank = source.kind === "page";

	const [title, setTitle] = useState(previous?.title ?? "");
	const [details, setDetails] = useState(previous?.details ?? false);
	const [images, setImages] = useState(previous?.images ?? false);
	const pro = useEntitlement("pro");
	const [intro, setIntro] = useState(previous?.intro ?? "");
	const [filter, setFilter] = useState(previous?.filter ?? "");
	const [automatic, setAutomatic] = useState(previous?.automatic ?? false);
	const [layout, setLayout] = useState<ShareRequest["layout"]>(previous?.layout);

	const [parts, setParts] = useState(() =>
		Array.from(previous?.sections ?? [], (value) => ({ value, id: createUuid() })),
	);
	const [choosing, setChoosing] = useState(false);
	const add = (value: Part) => setParts([...parts, { value, id: createUuid() }]);
	const change = (id: string, patch: Partial<Part>) =>
		setParts(
			parts.map((part) => (part.id === id ? { id, value: { ...part.value, ...patch } } : part)),
		);
	const move = (from: number, to: number) => {
		const next = [...parts];
		const [part] = next.splice(from, 1);
		next.splice(to, 0, part);
		setParts(next);
		Effect.runFork(selectionHaptic);
	};
	const canUpdate = source.kind === "collection" && !filter.trim();
	const optionFor = (part: Part) =>
		datasets.data?.find(
			({ dataset }) =>
				dataset.packageId === part.dataset?.packageId &&
				dataset.scope === part.dataset.scope &&
				dataset.query === part.dataset.query,
		);
	const needsData = blank && !parts.some((part) => part.value.source ?? part.value.dataset);
	const preview = prepare.data;
	const request: ShareRequest = {
		...(source.kind === "entry" ? { entry } : {}),
		source,
		images,
		details,
		...(layout ? { layout } : {}),
		...(intro.trim() ? { intro: intro.trim() } : {}),
		...(filter.trim() ? { filter: filter.trim() } : {}),
		...(automatic && canUpdate ? { automatic: true } : {}),
		...(parts.length
			? {
					sections: Array.from(parts, ({ value }) => ({
						...value,
						plot: optionFor(value)?.plot,
						heading: value.heading.trim(),
						body: value.body?.trim() ?? "",
					})),
				}
			: {}),
		...(title.trim() ? { title: title.trim() } : {}),
	};
	return (
		<Dialog
			size="lg"
			onClose={close}
			dismissible={!busy}
			closeLabel={t(kernelMessage("common.action.close"))}
			title={t(
				preview ? kernelMessage("client.publishing.preview") : kernelMessage("common.action.share"),
			)}
			footer={
				<div className="flex flex-wrap justify-end gap-2">
					<Button
						variant="ghost"
						disabled={busy || prepare.isPending}
						onClick={() => (preview ? prepare.reset() : close())}
					>
						{t(
							preview ? kernelMessage("common.action.back") : kernelMessage("common.action.cancel"),
						)}
					</Button>
					{preview ? (
						<Button loading={busy} onClick={() => publish(preview.preparation)}>
							<AppIcon name="link" />
							{t(
								previous?.active
									? kernelMessage("client.publishing.update")
									: kernelMessage("client.publishing.create"),
							)}
						</Button>
					) : (
						<Button
							loading={prepare.isPending}
							onClick={() => prepare.mutate(request)}
							disabled={
								needsData ||
								(blank && !title.trim()) ||
								(source.kind === "entry" && !entry.name && !entry.date && !entry.fields.length) ||
								parts.some(({ value }) => {
									const option = optionFor(value);
									return (
										!value.heading.trim() ||
										(option?.choose &&
											(!value.record ||
												(option.text && !value.record.text && !value.record.percent)))
									);
								})
							}
						>
							{t(kernelMessage("client.publishing.preview"))}
						</Button>
					)}
				</div>
			}
		>
			<div className="grid gap-5">
				<p className="text-body text-text-muted">
					{t(
						hasAutomaticSections(request)
							? kernelMessage("client.publishing.auto-audience")
							: kernelMessage("client.publishing.audience"),
					)}
				</p>
				{preview ? (
					<>
						{previous?.active ? <ComparePage page={previous.page} /> : null}
						{preview.excluded > 0 ? (
							<p role="status">{t(kernelMessage("client.publishing.excluded"))}</p>
						) : null}
						<PageContent content={preview.content} />
					</>
				) : (
					<>
						<label className="grid gap-2 font-medium">
							{t(
								blank
									? kernelMessage("client.publishing.page-title")
									: kernelMessage("client.publishing.title"),
							)}
							<TextField
								value={title}
								maxLength={180}
								disabled={prepare.isPending}
								onChange={(event) => setTitle(event.target.value)}
							/>
						</label>
						{source.kind === "entry" ? (
							<AnswerSelection source={source} selection={entry} change={setEntry} />
						) : null}
						{needsData ? <p>{t(kernelMessage("client.publishing.blank-hint"))}</p> : null}
						{source.kind === "collection" || source.kind === "item" ? (
							<RowGroup>
								<SwitchRow
									checked={details}
									onChange={setDetails}
									disabled={prepare.isPending}
									title={t(kernelMessage("client.publishing.details"))}
								/>
								<SwitchRow
									checked={images}
									onChange={setImages}
									disabled={prepare.isPending}
									title={t(kernelMessage("client.publishing.images"))}
								/>
							</RowGroup>
						) : null}
						{pro ? (
							<>
								{canUpdate ? (
									<SwitchRow
										checked={automatic}
										onChange={setAutomatic}
										title={t(kernelMessage("client.publishing.automatic"))}
										description={t(kernelMessage("client.publishing.automatic-hint"))}
									/>
								) : null}
								<label className="grid gap-2">
									{t(kernelMessage("client.publishing.intro"))}
									<TextArea
										rows={2}
										value={intro}
										maxLength={4000}
										onChange={(e) => setIntro(e.target.value)}
									/>
								</label>
								<div className="flex flex-wrap gap-2">
									{(["list", "grid"] as const).map((kind) => (
										<Button
											key={kind}
											aria-pressed={layout === kind}
											variant={layout === kind ? "primary" : "secondary"}
											onClick={() => setLayout(layout === kind ? undefined : kind)}
										>
											<AppIcon name={kind} />
											{t(
												kind === "list"
													? kernelMessage("client.publishing.list")
													: kernelMessage("client.publishing.grid"),
											)}
										</Button>
									))}
								</div>
								{source.kind === "collection" && !automatic ? (
									<label className="grid gap-2">
										{t(kernelMessage("client.publishing.filter"))}
										<TextField
											value={filter}
											maxLength={180}
											onChange={(e) => setFilter(e.target.value)}
										/>
									</label>
								) : null}
								{parts.map(({ id, value }, index) => {
									const option = optionFor(value);
									return (
										<section key={id} className="grid gap-3 border-t border-border pt-4">
											<div className="flex flex-wrap items-end gap-1">
												<label className="grid min-w-0 flex-1 gap-2">
													{t(kernelMessage("client.publishing.heading"))}
													<TextField
														maxLength={180}
														value={value.heading}
														onChange={(e) => change(id, { heading: e.target.value })}
													/>
												</label>
												<IconButton
													disabled={!index}
													onClick={() => move(index, index - 1)}
													label={t(
														kernelMessage("client.records.ratings.move-up", {
															name: value.heading,
														}),
													)}
												>
													<AppIcon name="arrow-up" />
												</IconButton>
												<IconButton
													disabled={index === parts.length - 1}
													onClick={() => move(index, index + 1)}
													label={t(
														kernelMessage("client.records.ratings.move-down", {
															name: value.heading,
														}),
													)}
												>
													<AppIcon name="arrow-down" />
												</IconButton>
												<IconButton
													onClick={() => add(value)}
													disabled={parts.length >= 15}
													label={t(kernelMessage("client.publishing.duplicate"))}
												>
													<AppIcon name="copy" />
												</IconButton>
												<IconButton
													label={t(kernelMessage("common.action.remove"))}
													onClick={() => setParts(parts.filter((part) => part.id !== id))}
												>
													<AppIcon name="trash-2" />
												</IconButton>
											</div>
											{option?.choose ? (
												<RecordPicker
													option={option}
													choice={value.record}
													change={(record) => change(id, { record })}
												/>
											) : null}
											<label className="grid gap-2">
												{t(kernelMessage("client.publishing.body"))}
												<TextArea
													maxLength={4000}
													value={value.body ?? ""}
													rows={option?.choose ? 1 : 2}
													onChange={(e) => change(id, { body: e.target.value })}
												/>
											</label>
											{value.source || option?.details || option?.images ? (
												<RowGroup>
													{value.source || option?.details ? (
														<SwitchRow
															checked={value.details}
															title={t(kernelMessage("client.publishing.details"))}
															onChange={(checked) => change(id, { details: checked })}
														/>
													) : null}
													{value.source || option?.images ? (
														<SwitchRow
															checked={value.images}
															title={t(kernelMessage("client.publishing.images"))}
															onChange={(checked) => change(id, { images: checked })}
														/>
													) : null}
													{value.source?.kind === "collection" && !value.filter ? (
														<SwitchRow
															checked={value.automatic ?? false}
															title={t(kernelMessage("client.publishing.automatic"))}
															onChange={(checked) => change(id, { automatic: checked })}
															description={t(kernelMessage("client.publishing.automatic-hint"))}
														/>
													) : null}
												</RowGroup>
											) : null}
										</section>
									);
								})}
								{parts.length < 15 ? (
									<div className="flex flex-wrap gap-2">
										<Button
											variant="secondary"
											onClick={() => add({ heading: "", images: false, details: false })}
										>
											{t(kernelMessage("client.publishing.text"))}
										</Button>
										<Button variant="secondary" onClick={() => setChoosing(true)}>
											{t(kernelMessage("client.publishing.collection"))}
										</Button>
										{datasets.data?.map(({ label, dataset }) => (
											<Button
												variant="secondary"
												key={`${dataset.scope}/${dataset.packageId}/${dataset.query}`}
												onClick={() =>
													add({ dataset, images: false, details: false, heading: t(label) })
												}
											>
												<AppIcon name="plus" />
												{t(label)}
											</Button>
										))}
									</div>
								) : null}
								{choosing ? (
									<CollectionPicker
										footer={null}
										onClose={() => setChoosing(false)}
										closeLabel={t(kernelMessage("common.action.close"))}
										title={t(kernelMessage("client.publishing.collection"))}
										onChosen={(id, name) => {
											setChoosing(false);
											add({
												images: false,
												details: false,
												heading: name ?? "",
												source: { id, kind: "collection" },
											});
										}}
									/>
								) : null}
							</>
						) : null}
					</>
				)}
				<Failure error={prepare.error ?? error} />
			</div>
		</Dialog>
	);
}
const actionLabel = (action: Withdrawal["action"]) =>
	({
		stop: kernelMessage("client.publishing.stop"),
		delete: kernelMessage("common.action.delete"),
		remove: kernelMessage("client.publishing.remove"),
		revoke: kernelMessage("client.publishing.revoke"),
	})[action];
export function SharedPages({
	close,
	source,
}: {
	readonly close: () => void;
	readonly source: undefined | ShareSource;
}) {
	const t = useT();
	const pro = useEntitlement("pro");
	const [access, setAccess] = useState<SharedPageSummary>();
	const review = useRyotMutation(prepareMutation);
	const [reviewing, setReviewing] = useState<SharedPageSummary>();
	const inspect = (p: SharedPageSummary, section?: number) => {
		setReviewing(p);
		review.mutate({ section, page: p.page });
	};
	const pages = useRyotQuery(pagesQuery, undefined);
	const link = useRyotMutation(linkMutation);
	const withdraw = useRyotMutation(withdrawMutation);
	const update = useRyotMutation(updateNowMutation);
	const [editing, setEditing] = useState<ShareSource>();
	const [confirm, setConfirm] = useState<Withdrawal>();
	const selected = editing ?? source;
	const dismiss = () => {
		setEditing(undefined);
		if (source) {
			close();
		}
	};
	const previous = pages.data?.pages.find(
		(p) => p.source.kind === selected?.kind && p.source.id === selected.id,
	);
	const approve = (preparation: string) =>
		void Effect.runPromise(
			link.mutateEffect({ preparation }).pipe(
				Effect.tap(() =>
					Effect.sync(() => {
						dismiss();
						pages.refetch();
					}),
				),
				Effect.ignore,
			),
		);
	const remove = (input: Withdrawal) =>
		void Effect.runPromise(
			withdraw.mutateEffect(input).pipe(
				Effect.tap(() =>
					Effect.sync(() => {
						setConfirm(undefined);
						pages.refetch();
					}),
				),
				Effect.ignore,
			),
		);
	if (pages.isPending) {
		return <Skeleton className="h-24" />;
	}
	return (
		<div className="grid gap-5">
			{pro && !source ? (
				<div>
					<Button
						variant="secondary"
						onClick={() => setEditing({ kind: "page", id: EntityId.make(createUuid()) })}
					>
						<AppIcon name="plus" />
						{t(kernelMessage("client.publishing.blank"))}
					</Button>
				</div>
			) : null}
			<Failure
				error={
					pages.error ??
					(selected || confirm ? null : (link.error ?? withdraw.error ?? update.error))
				}
			/>
			{link.data === null && !isNativePlatform() ? (
				<StatusMessage tone="success">{t(kernelMessage("client.publishing.saved"))}</StatusMessage>
			) : null}
			{link.data ? (
				<div className="grid gap-2">
					<StatusMessage tone="error">
						{t(kernelMessage("ui.copy-field.copy-failed"))}
					</StatusMessage>
					<TextField readOnly value={link.data} onFocus={(event) => event.target.select()} />
				</div>
			) : null}
			{pages.data?.pages.length === 0 ? (
				<p className="text-text-muted">{t(kernelMessage("client.publishing.empty"))}</p>
			) : null}
			{pages.data?.pages.map((p) => (
				<section
					key={p.page}
					className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-5"
				>
					<div className="grid min-w-0 gap-1">
						<h2 className="text-heading font-semibold break-words">{p.title}</h2>
						{p.address ? (
							<a
								className="text-label text-brand-text underline"
								href={pages.data?.origin + publicPath(p.address)}
							>
								{publicPath(p.address)}
							</a>
						) : null}
						<LinkTimes openedAt={p.openedAt} />
						{p.paused ? <p>{t(kernelMessage("client.publishing.paused"))}</p> : null}
						<p className="text-label text-text-muted">
							{t(
								p.active
									? kernelMessage("sdk.browser.item-count", { count: p.count })
									: kernelMessage("client.publishing.private"),
							)}
						</p>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						{p.primary ? (
							<Button disabled={link.isPending} onClick={() => link.mutate({ page: p.page })}>
								<AppIcon name={isNativePlatform() ? "share" : "link"} />
								{t(
									isNativePlatform()
										? kernelMessage("common.action.share")
										: kernelMessage("client.publishing.copy"),
								)}
							</Button>
						) : null}
						<Button
							variant="secondary"
							onClick={() => {
								link.reset();
								setEditing(p.source);
							}}
						>
							{t(
								p.active
									? kernelMessage("common.action.refresh")
									: kernelMessage("common.action.share"),
							)}
						</Button>
						{p.active && (pro || p.address || p.links.length) ? (
							<Button variant="ghost" onClick={() => setAccess(p)}>
								{t(kernelMessage("client.publishing.access"))}
							</Button>
						) : null}
						<MenuButton
							label={t(kernelMessage("sdk.screen.more-actions"))}
							items={[
								...(p.count
									? [
											{
												key: "review",
												onSelect: () => inspect(p),
												label: t(kernelMessage("client.publishing.review")),
											},
										]
									: []),
								...(pro && p.active && hasAutomaticSections(p)
									? [
											{
												key: "update-now",
												label: t(kernelMessage("client.publishing.update-now")),
												onSelect: () =>
													void Effect.runPromise(
														update.mutateEffect({ page: p.page }).pipe(
															Effect.tap(() => Effect.sync(() => pages.refetch())),
															Effect.ignore,
														),
													),
											},
										]
									: []),
								...(pro && p.active && p.sections?.length
									? [
											{ heading: p.title, source: p.source, dataset: undefined },
											...p.sections,
										].flatMap((part, index) =>
											part.source?.kind === "page" || (!part.source && !part.dataset)
												? []
												: [
														{
															key: `refresh-${index}`,
															onSelect: () => inspect(p, index),
															label: t(
																kernelMessage("client.publishing.refresh-part", {
																	name: part.heading,
																}),
															),
														},
													],
										)
									: []),
								...(["revoke", "stop", "delete"] as const)
									.filter(
										(action) =>
											action === "delete" || (action === "revoke" ? p.primary : p.count > 0),
									)
									.map((action) => ({
										key: action,
										destructive: true,
										label: t(actionLabel(action)),
										onSelect: () => {
											link.reset();
											withdraw.reset();
											setConfirm({ action, page: p.page });
										},
									})),
							]}
						/>
					</div>
				</section>
			))}
			{access && pages.data ? (
				<Access
					page={access}
					origin={pages.data.origin}
					close={() => setAccess(undefined)}
					refresh={() => {
						setAccess(undefined);
						pages.refetch();
					}}
					revoke={(id) => {
						setAccess(undefined);
						setConfirm({ link: id, action: "revoke", page: access.page });
					}}
					copy={(input) => {
						setAccess(undefined);
						void Effect.runPromise(
							link.mutateEffect(input).pipe(
								Effect.tap(() => Effect.sync(() => pages.refetch())),
								Effect.ignore,
							),
						);
					}}
				/>
			) : null}
			<Failure error={review.error} />
			{review.data ? (
				<Dialog
					size="lg"
					onClose={() => review.reset()}
					title={t(kernelMessage("client.publishing.review"))}
					closeLabel={t(kernelMessage("common.action.close"))}
					footer={
						review.data.readOnly ? undefined : (
							<Button
								loading={link.isPending}
								onClick={() => {
									if (review.data) {
										approve(review.data.preparation);
										review.reset();
									}
								}}
							>
								{t(
									reviewing?.active
										? kernelMessage("client.publishing.update")
										: kernelMessage("client.publishing.create"),
								)}
							</Button>
						)
					}
				>
					{reviewing?.active && !review.data.readOnly ? (
						<ComparePage page={reviewing.page} />
					) : null}
					<PageContent
						content={review.data.content}
						remove={
							reviewing && review.data.readOnly && reviewing.count > 1
								? (item) => {
										review.reset();
										setConfirm({ item, action: "remove", page: reviewing.page });
									}
								: undefined
						}
					/>
				</Dialog>
			) : null}
			{selected && pages.data ? (
				<Editor
					close={dismiss}
					source={selected}
					publish={approve}
					error={link.error}
					previous={previous}
					busy={link.isPending}
				/>
			) : null}
			{confirm ? (
				<Dialog
					kind="alert"
					onClose={() => setConfirm(undefined)}
					title={t(actionLabel(confirm.action))}
					closeLabel={t(kernelMessage("common.action.close"))}
					footer={
						<Button variant="danger" loading={withdraw.isPending} onClick={() => remove(confirm)}>
							{t(actionLabel(confirm.action))}
						</Button>
					}
				>
					<p>
						{t(
							{
								revoke: kernelMessage("client.publishing.confirm"),
								stop: kernelMessage("client.publishing.stop-confirm"),
								remove: kernelMessage("client.publishing.remove-confirm"),
								delete: kernelMessage("client.publishing.delete-confirm"),
							}[confirm.action],
						)}
					</p>
					<Failure error={withdraw.error} />
				</Dialog>
			) : null}
		</div>
	);
}
