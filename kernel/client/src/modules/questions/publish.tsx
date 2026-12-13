import type { QuestionResult } from "@ryot-io/contract/modules/applications/questions";
import { useFormatters, useLocale, useT, useTextDirection } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation } from "@ryot-io/plugin-client-sdk/react";
import { Button, Checkbox, Dialog, Field, StatusMessage, TextField } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Effect } from "effect";
import { useRef, useState } from "react";

import { useEdge } from "#/modules/shell/authenticated-shell-context";

import { measureText, type Publication, publicationHtml } from "./publication";
import { downloadPublicationMutation, resultRowKey } from "./service";

type ResultRow = QuestionResult["rows"][number];

export function PublishResults(props: {
	readonly unit: string | undefined;
	readonly rows: readonly ResultRow[];
}) {
	const t = useT();
	const edge = useEdge();
	const download = useRyotMutation(downloadPublicationMutation);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const [open, setOpen] = useState(false);
	const [title, setTitle] = useState("");
	const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
	const trimmed = title.trim();
	const publication = usePublication(
		trimmed,
		props.unit,
		props.rows.filter((row) => chosen.has(resultRowKey(row))),
	);
	const ready = trimmed !== "" && publication.rows.length > 0;
	const close = () => {
		setOpen(false);
		setTitle("");
		setChosen(new Set());
		download.reset();
	};
	const toggle = (key: string, checked: boolean) => {
		const next = new Set(chosen);
		if (checked) {
			next.add(key);
		} else {
			next.delete(key);
		}
		setChosen(next);
	};
	const submit = () =>
		void Effect.runPromise(
			download
				.mutateEffect({ title: trimmed, html: publicationHtml(publication) })
				.pipe(Effect.match({ onSuccess: close, onFailure: () => undefined })),
		);
	return (
		<>
			<Button size="sm" variant="ghost" ref={triggerRef} onClick={() => setOpen(true)}>
				<AppIcon name="download" />
				{t(kernelMessage("client.questions.publish.open"))}
			</Button>
			{open ? (
				<Dialog
					size="lg"
					onClose={close}
					triggerRef={triggerRef}
					placement={edge.compact ? "sheet" : "center"}
					closeLabel={t(kernelMessage("common.action.close"))}
					title={t(kernelMessage("client.questions.publish.title"))}
					description={t(kernelMessage("client.questions.publish.detail"))}
					footer={
						<>
							<Button onClick={close} variant="secondary" disabled={download.isPending}>
								{t(kernelMessage("common.action.cancel"))}
							</Button>
							<Button onClick={submit} disabled={!ready} loading={download.isPending}>
								<AppIcon name="download" />
								{t(kernelMessage("client.questions.publish.download"))}
							</Button>
						</>
					}
				>
					<form
						className="grid gap-5"
						onSubmit={(event) => {
							event.preventDefault();
							if (ready && !download.isPending) {
								submit();
							}
						}}
					>
						<Field label={t(kernelMessage("client.questions.publish.name"))}>
							{(control) => (
								<TextField
									{...control}
									value={title}
									maxLength={120}
									onChange={(event) => setTitle(event.target.value)}
								/>
							)}
						</Field>
						<fieldset className="grid gap-1">
							<legend className="mb-1 text-label font-semibold text-text-muted">
								{t(kernelMessage("client.questions.publish.choose"))}
							</legend>
							<ul className="grid divide-y divide-border">
								{props.rows.map((row) => {
									const key = resultRowKey(row);
									return (
										<li key={key} className="flex items-center justify-between gap-3 py-1.5">
											<Checkbox
												label={row.label}
												className="min-w-0"
												checked={chosen.has(key)}
												onChange={(checked) => toggle(key, checked)}
											/>
											<span className="shrink-0 text-label text-text-muted tabular-nums">
												{t(kernelMessage("client.questions.count", { count: row.count }))}
											</span>
										</li>
									);
								})}
							</ul>
						</fieldset>
						<PublicationPreview publication={publication} />
						{download.status === "error" ? (
							<StatusMessage tone="error">
								{t(kernelMessage("client.questions.publish.failed"))}
							</StatusMessage>
						) : null}
					</form>
				</Dialog>
			) : null}
		</>
	);
}

function usePublication(
	title: string,
	unit: string | undefined,
	rows: readonly ResultRow[],
): Publication {
	const t = useT();
	const locale = useLocale();
	const direction = useTextDirection();
	const formatters = useFormatters();
	const most = Math.max(0, ...rows.map((row) => row.count));
	return {
		title,
		locale,
		direction,
		summary: t(kernelMessage("client.questions.total", { count: rows.length })),
		rows: rows.map((row) => ({
			label: row.label,
			key: resultRowKey(row),
			share: most === 0 ? 0 : Math.round((row.count / most) * 10000) / 100,
			count: t(kernelMessage("client.questions.count", { count: row.count })),
			measure:
				unit === undefined || row.value === null
					? null
					: measureText(t, formatters, unit, row.value),
		})),
	};
}

function PublicationPreview(props: { readonly publication: Publication }) {
	const t = useT();
	const { publication } = props;
	const label = t(kernelMessage("client.questions.publish.preview"));
	return (
		<section aria-label={label} className="grid gap-3 border-t border-border pt-4">
			<h3 className="text-label font-semibold text-text-muted">{label}</h3>
			{publication.rows.length === 0 ? (
				<p className="text-body text-text-muted">
					{t(kernelMessage("client.questions.publish.empty"))}
				</p>
			) : (
				<div className="grid gap-3">
					<div className="grid gap-0.5">
						<p className="text-heading font-semibold break-words text-text">{publication.title}</p>
						<p className="text-label text-text-muted tabular-nums">{publication.summary}</p>
					</div>
					<ol className="divide-y divide-border">
						{publication.rows.map((row) => (
							<li key={row.key} className="grid gap-1.5 py-2.5">
								<span className="flex items-baseline justify-between gap-3">
									<span className="min-w-0 break-words text-body text-text">{row.label}</span>
									<span className="flex shrink-0 items-baseline gap-3 tabular-nums">
										{row.measure === null ? null : (
											<span className="text-body font-semibold text-text">{row.measure}</span>
										)}
										<span className="text-label text-text-muted">{row.count}</span>
									</span>
								</span>
								<span
									aria-hidden="true"
									className="block h-1 overflow-hidden rounded-full bg-surface-2"
								>
									<span
										style={{ width: `${row.share}%` }}
										className="block h-full rounded-full bg-accent"
									/>
								</span>
							</li>
						))}
					</ol>
				</div>
			)}
		</section>
	);
}
