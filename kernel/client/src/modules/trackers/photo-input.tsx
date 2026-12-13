import type { TrackerPhotos } from "@ryot-io/contract/modules/applications/trackers";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation } from "@ryot-io/plugin-client-sdk/react";
import { FieldMessage, FileButton, IconButton, Spinner } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { photoGridClassName, PhotoThumbnail, PhotoTile } from "./photo-gallery";
import {
	PHOTO_LIMIT,
	PHOTO_MIMES,
	type PhotoMime,
	photoMime,
	photoRejection,
	uploadPhotoMutation,
} from "./photo-service";

type PendingPhoto = {
	readonly file: File;
	readonly key: string;
	readonly failed: boolean;
	readonly mime: PhotoMime;
};

export function PhotoInput(props: {
	readonly disabled: boolean;
	readonly value: undefined | TrackerPhotos;
	readonly onChange: (value: undefined | TrackerPhotos) => void;
	readonly onUnsettledChange?: undefined | ((unsettled: boolean) => void);
}) {
	const t = useT();
	const ids = props.value?.ids ?? [];
	const latest = useRef(ids);
	useLayoutEffect(() => {
		latest.current = ids;
	});
	const [pending, setPending] = useState<readonly PendingPhoto[]>([]);
	const [rejection, setRejection] = useState<Message | undefined>();
	const count = ids.length + pending.length;
	const failures = pending.filter((photo) => photo.failed).length;
	const unsettled = pending.length > 0;
	const report = useEffectEvent((next: boolean) => props.onUnsettledChange?.(next));
	useEffect(() => {
		if (!unsettled) {
			return undefined;
		}
		report(true);
		return () => report(false);
	}, [unsettled]);
	const commit = (next: readonly string[]) => {
		latest.current = next;
		props.onChange(next.length === 0 ? undefined : { ids: next, kind: "photos" });
	};
	const settle = (key: string, failed: boolean) =>
		setPending((current) =>
			current.map((photo) => (photo.key === key ? { ...photo, failed } : photo)),
		);
	const drop = (key: string) =>
		setPending((current) => current.filter((photo) => photo.key !== key));
	const removeLabel = (position: number) =>
		t(kernelMessage("client.records.photos.remove", { position }));
	const photoLabel = (position: number) =>
		t(kernelMessage("client.records.photos.photo", { count, position }));
	return (
		<div className="grid gap-2">
			<ul className={photoGridClassName}>
				{ids.map((id, index) => (
					<li key={id}>
						{props.disabled ? (
							<PhotoTile>
								<div
									role="img"
									aria-label={photoLabel(index + 1)}
									className="flex size-full items-center justify-center text-text-subtle"
								>
									<AppIcon size="lg" name="image" />
								</div>
							</PhotoTile>
						) : (
							<PhotoThumbnail id={id} label={photoLabel(index + 1)}>
								<RemovePhoto
									label={removeLabel(index + 1)}
									onRemove={() => commit(latest.current.filter((current) => current !== id))}
								/>
							</PhotoThumbnail>
						)}
					</li>
				))}
				{pending.map((photo, index) => (
					<li key={photo.key}>
						<UploadingPhoto
							photo={photo}
							disabled={props.disabled}
							onRemove={() => drop(photo.key)}
							onRetry={() => settle(photo.key, false)}
							onFailed={() => settle(photo.key, true)}
							removeLabel={removeLabel(ids.length + index + 1)}
							onUploaded={(id) => {
								drop(photo.key);
								commit([...latest.current, id]);
							}}
						/>
					</li>
				))}
				{count < PHOTO_LIMIT ? (
					<li>
						<FileButton
							variant="outline"
							disabled={props.disabled}
							accept={PHOTO_MIMES.join(",")}
							className="aspect-square w-full flex-col border-dashed text-text-muted"
							onPick={(file) => {
								const problem = photoRejection(file);
								setRejection(problem);
								const mime = photoMime(file);
								if (problem === undefined && mime !== undefined) {
									setPending((current) => [
										...current,
										{ file, mime, failed: false, key: createUuid() },
									]);
								}
							}}
						>
							<AppIcon name="plus" />
							<span className="text-label">{t(kernelMessage("client.records.photos.add"))}</span>
						</FileButton>
					</li>
				) : null}
			</ul>
			{rejection === undefined ? null : <FieldMessage>{t(rejection)}</FieldMessage>}
			{failures === 0 ? null : (
				<FieldMessage>
					{t(kernelMessage("client.records.photos.upload-failed", { count: failures }))}
				</FieldMessage>
			)}
		</div>
	);
}

function RemovePhoto(props: { readonly label: Text; readonly onRemove: () => void }) {
	return (
		<IconButton
			size="sm"
			tone="filled"
			label={props.label}
			onClick={props.onRemove}
			className="absolute end-1 top-1 shadow-sm"
		>
			<AppIcon name="x" />
		</IconButton>
	);
}

function UploadingPhoto(props: {
	readonly removeLabel: Text;
	readonly disabled: boolean;
	readonly photo: PendingPhoto;
	readonly onRetry: () => void;
	readonly onFailed: () => void;
	readonly onRemove: () => void;
	readonly onUploaded: (id: string) => void;
}) {
	const t = useT();
	const upload = useRyotMutation(uploadPhotoMutation);
	const start = () => upload.mutate({ file: props.photo.file, mime: props.photo.mime });
	const begin = useEffectEvent(start);
	const settle = useEffectEvent((status: typeof upload.status, id: string | undefined) => {
		if (status === "success" && id !== undefined) {
			props.onUploaded(id);
		} else if (status === "error") {
			props.onFailed();
		}
	});
	useEffect(() => begin(), []);
	useEffect(() => settle(upload.status, upload.data), [upload.status, upload.data]);
	return (
		<PhotoTile className={props.photo.failed ? "border border-danger" : undefined}>
			{props.photo.failed ? (
				<div className="flex size-full items-center justify-center text-danger">
					<IconButton
						size="sm"
						disabled={props.disabled}
						label={t(kernelMessage("common.action.try-again"))}
						onClick={() => {
							props.onRetry();
							start();
						}}
					>
						<AppIcon name="rotate-ccw" />
					</IconButton>
				</div>
			) : (
				<div
					role="status"
					aria-label={t(kernelMessage("client.records.photos.uploading"))}
					className="flex size-full items-center justify-center text-text-muted"
				>
					<Spinner />
				</div>
			)}
			{props.photo.failed && !props.disabled ? (
				<RemovePhoto label={props.removeLabel} onRemove={props.onRemove} />
			) : null}
		</PhotoTile>
	);
}
