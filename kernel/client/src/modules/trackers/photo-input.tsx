import type { TrackerPhotos } from "@ryot-io/contract/modules/applications/trackers";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation } from "@ryot-io/plugin-client-sdk/react";
import { FieldMessage, FileButton, IconButton, Spinner } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect, Exit } from "effect";
import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";

import { photoGridClassName, PhotoThumbnail, PhotoTile } from "./photo-gallery";
import {
	discardQueuedPhotoMutation,
	type PhotoUploadOutcome,
	queuedPhotoStatesMutation,
	queuePhotoMutation,
	uploadQueuedPhotoMutation,
} from "./photo-queue";
import {
	PHOTO_LIMIT,
	PHOTO_MIMES,
	type PhotoMime,
	photoMime,
	photoRejection,
} from "./photo-service";

type QueuedStatus = "failed" | "offline" | "uploading";

type QueuedPhoto = {
	readonly stored: boolean;
	readonly status: QueuedStatus;
	readonly source?: { readonly file: File; readonly mime: PhotoMime };
};

const PhotoDraftContext = createContext<null | string>(null);

/** Ties photos queued inside it to an entry draft, so abandoning the draft can drop them. */
export function PhotoDraftScope(props: { readonly entryId: string; readonly children: ReactNode }) {
	return <PhotoDraftContext value={props.entryId}>{props.children}</PhotoDraftContext>;
}

const without = <V,>(map: ReadonlyMap<string, V>, id: string) => {
	const next = new Map(map);
	next.delete(id);
	return next;
};

export function PhotoInput(props: {
	readonly disabled: boolean;
	readonly value: undefined | TrackerPhotos;
	readonly onChange: (value: undefined | TrackerPhotos) => void;
	readonly onUnsettledChange?: undefined | ((unsettled: boolean) => void);
}) {
	const t = useT();
	const entryId = useContext(PhotoDraftContext);
	const ids = props.value?.ids ?? [];
	const latest = useRef(ids);
	useLayoutEffect(() => {
		latest.current = ids;
	});
	const states = useRyotMutation(queuedPhotoStatesMutation);
	const discard = useRyotMutation(discardQueuedPhotoMutation);
	const [queued, setQueued] = useState<ReadonlyMap<string, QueuedPhoto>>(() => new Map());
	const [restored, setRestored] = useState(props.disabled || ids.length === 0);
	const [rejection, setRejection] = useState<Message | undefined>();
	const restore = useEffectEvent(() => {
		Effect.runFork(
			states.mutateEffect(latest.current).pipe(
				Effect.match({
					onFailure: () => setRestored(true),
					onSuccess: (found) => {
						setQueued(
							new Map(
								[...found].map(([id, failed]) => [
									id,
									{ stored: true, status: failed ? ("failed" as const) : ("uploading" as const) },
								]),
							),
						);
						setRestored(true);
					},
				}),
			),
		);
	});
	useEffect(() => {
		if (!restored) {
			restore();
		}
	}, [restored]);
	const shown = [...ids, ...[...queued.keys()].filter((id) => !ids.includes(id))];
	const count = shown.length;
	const statuses = [...queued.values()].map((photo) => photo.status);
	const failures = statuses.filter((status) => status === "failed").length;
	const waiting = statuses.filter((status) => status === "offline").length;
	const unsettled =
		!restored || [...queued.values()].some((photo) => !photo.stored || photo.status !== "offline");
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
	const settle = (id: string, change: Partial<QueuedPhoto>) =>
		setQueued((current) => {
			const photo = current.get(id);
			return photo === undefined ? current : new Map(current).set(id, { ...photo, ...change });
		});
	const removeQueued = (id: string) => {
		setQueued((current) => without(current, id));
		if (latest.current.includes(id)) {
			commit(latest.current.filter((current) => current !== id));
		}
		discard.mutate(id);
	};
	const removeLabel = (position: number) =>
		t(kernelMessage("client.records.photos.remove", { position }));
	const photoLabel = (position: number) =>
		t(kernelMessage("client.records.photos.photo", { count, position }));
	return (
		<div className="grid gap-2">
			<ul className={photoGridClassName}>
				{shown.map((id, index) => {
					const photo = queued.get(id);
					if (photo !== undefined) {
						return (
							<li key={id}>
								<QueuedPhotoTile
									id={id}
									photo={photo}
									entryId={entryId}
									disabled={props.disabled}
									onRemove={() => removeQueued(id)}
									removeLabel={removeLabel(index + 1)}
									onStatus={(status) => settle(id, { status })}
									onUploaded={() => setQueued((current) => without(current, id))}
									onQueued={() => {
										settle(id, { stored: true });
										commit([...latest.current, id]);
									}}
								/>
							</li>
						);
					}
					let saved = (
						<PhotoThumbnail id={id} label={photoLabel(index + 1)}>
							<RemovePhoto
								label={removeLabel(index + 1)}
								onRemove={() => commit(latest.current.filter((current) => current !== id))}
							/>
						</PhotoThumbnail>
					);
					if (props.disabled) {
						saved = (
							<PhotoTile>
								<div
									role="img"
									aria-label={photoLabel(index + 1)}
									className="flex size-full items-center justify-center text-text-subtle"
								>
									<AppIcon size="lg" name="image" />
								</div>
							</PhotoTile>
						);
					} else if (!restored) {
						saved = (
							<PhotoTile>
								<div
									role="status"
									aria-label={t(kernelMessage("client.records.photos.loading"))}
									className="flex size-full items-center justify-center text-text-muted"
								>
									<Spinner />
								</div>
							</PhotoTile>
						);
					}
					return <li key={id}>{saved}</li>;
				})}
				{count < PHOTO_LIMIT ? (
					<li>
						<FileButton
							variant="outline"
							accept={PHOTO_MIMES.join(",")}
							disabled={props.disabled || !restored}
							className="aspect-square w-full flex-col border-dashed text-text-muted"
							onPick={(file) => {
								const problem = photoRejection(file);
								setRejection(problem);
								const mime = photoMime(file);
								if (problem === undefined && mime !== undefined) {
									const id = createUuid();
									setQueued((current) =>
										new Map(current).set(id, {
											stored: false,
											status: "uploading",
											source: { file, mime },
										}),
									);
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
			{waiting === 0 ? null : (
				<p className="text-label text-text-muted">
					{t(kernelMessage("client.records.photos.waiting", { count: waiting }))}
				</p>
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

function QueuedPhotoTile(props: {
	readonly id: string;
	readonly removeLabel: Text;
	readonly disabled: boolean;
	readonly photo: QueuedPhoto;
	readonly onQueued: () => void;
	readonly onRemove: () => void;
	readonly entryId: null | string;
	readonly onUploaded: () => void;
	readonly onStatus: (status: QueuedStatus) => void;
}) {
	const t = useT();
	const queue = useRyotMutation(queuePhotoMutation);
	const upload = useRyotMutation(uploadQueuedPhotoMutation);
	const latest = useRef(props);
	useLayoutEffect(() => {
		latest.current = props;
	});
	const stored = useRef(props.photo.stored);
	const running = useRef(false);
	const { status } = props.photo;
	const finish = (exit: Exit.Exit<PhotoUploadOutcome, unknown>) => {
		running.current = false;
		if (Exit.isSuccess(exit)) {
			if (exit.value === "uploaded") {
				latest.current.onUploaded();
			} else {
				latest.current.onStatus("offline");
			}
		} else if (!Exit.hasInterrupts(exit)) {
			latest.current.onStatus("failed");
		}
	};
	const start = () => {
		if (running.current) {
			return;
		}
		running.current = true;
		props.onStatus("uploading");
		const { source } = props.photo;
		Effect.runFork(
			Effect.gen(function* () {
				if (!stored.current && source !== undefined) {
					yield* queue.mutateEffect({ ...source, id: props.id, entryId: props.entryId });
					stored.current = true;
					latest.current.onQueued();
				}
				return yield* upload.mutateEffect(props.id);
			}).pipe(Effect.exit, Effect.map(finish)),
		);
	};
	const begin = useEffectEvent(start);
	const initial = useRef(status);
	useEffect(() => {
		if (initial.current !== "failed") {
			begin();
		}
	}, []);
	useEffect(() => {
		if (status !== "offline") {
			return undefined;
		}
		const resume = () => begin();
		window.addEventListener("online", resume);
		return () => window.removeEventListener("online", resume);
	}, [status]);
	let content = (
		<div
			role="status"
			aria-label={t(kernelMessage("client.records.photos.uploading"))}
			className="flex size-full items-center justify-center text-text-muted"
		>
			<Spinner />
		</div>
	);
	if (status === "failed") {
		content = (
			<div className="flex size-full items-center justify-center text-danger">
				<IconButton
					size="sm"
					onClick={start}
					disabled={props.disabled}
					label={t(kernelMessage("common.action.try-again"))}
				>
					<AppIcon name="rotate-ccw" />
				</IconButton>
			</div>
		);
	} else if (status === "offline") {
		content = (
			<div
				role="img"
				className="flex size-full items-center justify-center text-text-muted"
				aria-label={t(kernelMessage("client.records.photos.waiting", { count: 1 }))}
			>
				<AppIcon size="lg" name="upload" />
			</div>
		);
	}
	return (
		<PhotoTile className={status === "failed" ? "border border-danger" : undefined}>
			{content}
			{status !== "uploading" && !props.disabled ? (
				<RemovePhoto label={props.removeLabel} onRemove={props.onRemove} />
			) : null}
		</PhotoTile>
	);
}
