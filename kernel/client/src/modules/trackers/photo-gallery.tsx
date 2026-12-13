import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, Dialog, IconButton, Skeleton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { type ReactNode, useEffect, useMemo, useState } from "react";

import { useEdge } from "#/modules/shell/authenticated-shell-context";

import { PhotoError, photoQuery, savePhotoCopyMutation } from "./photo-service";

const TILE = "relative aspect-square w-full overflow-hidden rounded-md bg-surface-2";

export const photoGridClassName = "grid grid-cols-3 gap-2 sm:grid-cols-4";

const failureReason = (error: null | Error) =>
	error instanceof PhotoError ? error.reason : kernelMessage("client.records.photos.load-failed");

export function PhotoTile(props: { readonly className?: string; readonly children: ReactNode }) {
	return <div className={clsx(TILE, props.className)}>{props.children}</div>;
}

export function PhotoGallery(props: { readonly ids: readonly string[] }) {
	const t = useT();
	const [open, setOpen] = useState<number | undefined>();
	if (open !== undefined && open >= props.ids.length) {
		setOpen(undefined);
	}
	return (
		<>
			<ul className={photoGridClassName}>
				{props.ids.map((id, index) => (
					<li key={id}>
						<PhotoThumbnail
							id={id}
							onOpen={() => setOpen(index)}
							label={t(
								kernelMessage("client.records.photos.photo", {
									position: index + 1,
									count: props.ids.length,
								}),
							)}
						/>
					</li>
				))}
			</ul>
			{open === undefined ? null : (
				<PhotoViewer
					index={open}
					ids={props.ids}
					onIndex={setOpen}
					onClose={() => setOpen(undefined)}
				/>
			)}
		</>
	);
}

export function PhotoThumbnail(props: {
	readonly id: string;
	readonly label: Text;
	readonly onOpen?: () => void;
	readonly children?: ReactNode;
}) {
	const t = useT();
	const photo = useRyotQuery(photoQuery, { id: props.id, size: "thumbnail" });
	let content;
	if (photo.data !== undefined) {
		const image = (
			<PhotoImage alt={props.label} image={photo.data} className="size-full object-cover" />
		);
		content =
			props.onOpen === undefined ? (
				image
			) : (
				<button
					type="button"
					onClick={props.onOpen}
					className="block size-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
				>
					{image}
				</button>
			);
	} else if (photo.isError) {
		content = (
			<div
				role="group"
				aria-label={props.label}
				className="flex size-full flex-col items-center justify-center gap-1 text-text-muted"
			>
				<AppIcon name="circle-alert" />
				<IconButton
					size="sm"
					onClick={photo.refetch}
					title={t(failureReason(photo.error))}
					label={t(kernelMessage("common.action.try-again"))}
				>
					<AppIcon name="rotate-ccw" />
				</IconButton>
			</div>
		);
	} else {
		content = <Skeleton className="size-full rounded-none" />;
	}
	return (
		<PhotoTile>
			{content}
			{props.children}
		</PhotoTile>
	);
}

function PhotoImage(props: {
	readonly alt: Text;
	readonly image: Blob;
	readonly className: string;
}) {
	const url = useMemo(() => URL.createObjectURL(props.image), [props.image]);
	useEffect(() => () => URL.revokeObjectURL(url), [url]);
	return <img src={url} alt={props.alt} className={props.className} />;
}

function PhotoViewer(props: {
	readonly index: number;
	readonly onClose: () => void;
	readonly ids: readonly string[];
	readonly onIndex: (index: number) => void;
}) {
	const t = useT();
	const edge = useEdge();
	const id = props.ids[props.index] ?? "";
	const photo = useRyotQuery(photoQuery, { id, size: "original" });
	const save = useRyotMutation(savePhotoCopyMutation);
	const title = t(
		kernelMessage("client.records.photos.photo", {
			count: props.ids.length,
			position: props.index + 1,
		}),
	);
	let content;
	if (photo.data !== undefined) {
		content = (
			<PhotoImage
				alt={title}
				image={photo.data}
				className="mx-auto max-h-[70vh] w-auto rounded-md object-contain"
			/>
		);
	} else if (photo.isError) {
		content = (
			<StatusMessage
				tone="error"
				action={{ onClick: photo.refetch, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(failureReason(photo.error))}
			</StatusMessage>
		);
	} else {
		content = (
			<StatusMessage tone="pending">
				{t(kernelMessage("client.records.photos.loading"))}
			</StatusMessage>
		);
	}
	const step = (offset: number) => {
		save.reset();
		props.onIndex(props.index + offset);
	};
	const original = photo.data;
	return (
		<Dialog
			size="lg"
			title={title}
			onClose={props.onClose}
			placement={edge.compact ? "sheet" : "center"}
			closeLabel={t(kernelMessage("common.action.close"))}
			footer={
				<div className="flex flex-wrap items-center gap-2">
					{props.ids.length > 1 ? (
						<div className="flex gap-1">
							<IconButton
								onClick={() => step(-1)}
								disabled={props.index === 0}
								label={t(kernelMessage("client.records.photos.previous"))}
							>
								<AppIcon name="chevron-left" />
							</IconButton>
							<IconButton
								onClick={() => step(1)}
								disabled={props.index === props.ids.length - 1}
								label={t(kernelMessage("client.records.photos.next"))}
							>
								<AppIcon name="chevron-right" />
							</IconButton>
						</div>
					) : null}
					<Button
						variant="secondary"
						className="ms-auto"
						loading={save.isPending}
						disabled={original === undefined}
						onClick={() =>
							original === undefined
								? undefined
								: save.mutate({
										original,
										name: t(kernelMessage("client.records.photos.file-name")),
									})
						}
					>
						<AppIcon name="download" />
						{t(kernelMessage("client.records.photos.save-copy"))}
					</Button>
				</div>
			}
		>
			<div className="grid gap-3">
				{content}
				{save.status === "error" ? (
					<StatusMessage tone="error">
						{t(
							save.error instanceof PhotoError
								? save.error.reason
								: kernelMessage("client.records.photos.save-failed"),
						)}
					</StatusMessage>
				) : null}
			</div>
		</Dialog>
	);
}
