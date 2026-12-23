import type { Text } from "@ryot-io/plugin-client-sdk/react";
import {
	collectManagedAssetLocators,
	ManagedAssetProvider,
	useRyotSchedule,
} from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { EmptyState, FileButton, IconButton, Notice } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { useState } from "react";

import type { WorkoutEditorDraft } from "../../shared/workout-editor-draft";
import type { WorkoutSetAssetLocator } from "../../shared/workout-set";
import { MediaPreview } from "../media-preview";
import { useFitnessMessages } from "../messages";
import { EditorSheet } from "./editor-sheet";
import { targetMedia, type WorkoutMediaKind, type WorkoutMediaTarget } from "./media-state";

const IMAGE_TYPES = "image/png,image/jpeg,image/gif,image/webp,image/avif,image/svg+xml";
const VIDEO_TYPES = "video/mp4,video/webm,video/quicktime";

export function WorkoutMediaOverlay(props: {
	readonly label: Text;
	readonly disabled: boolean;
	readonly canUpload: boolean;
	readonly uploading: boolean;
	readonly onClose: () => void;
	readonly draft: WorkoutEditorDraft;
	readonly target: WorkoutMediaTarget;
	readonly onRemove: (kind: WorkoutMediaKind, asset: WorkoutSetAssetLocator) => void;
	readonly onUpload: (kind: WorkoutMediaKind, file: File) => Effect.Effect<void, unknown>;
}) {
	const text = useFitnessMessages();
	const schedule = useRyotSchedule();
	const [error, setError] = useState<string>();
	const current = targetMedia(props.draft, props.target);
	if (current === undefined) {
		return null;
	}
	const upload = (kind: WorkoutMediaKind, file: File) => {
		setError(undefined);
		schedule.run(
			props
				.onUpload(kind, file)
				.pipe(
					Effect.match({
						onSuccess: () => undefined,
						onFailure: () => setError(text("client.editor-media.upload-failed")),
					}),
					Effect.asVoid,
				),
			() => undefined,
		);
	};
	const disabled = props.disabled || props.uploading;
	const assets = [
		...current.images.map((asset) => ({ asset, kind: "images" as const })),
		...current.videos.map((asset) => ({ asset, kind: "videos" as const })),
	];
	return (
		<EditorSheet
			onClose={props.onClose}
			closeLabel={text("client.editor-media.close")}
			title={text("client.editor-media.title", { label: props.label })}
			footer={
				props.canUpload ? (
					<>
						<FileButton
							variant="secondary"
							disabled={disabled}
							accept={IMAGE_TYPES}
							onPick={(file) => upload("images", file)}
						>
							<AppIcon name="image" />
							{text("client.editor-media.add-photo")}
						</FileButton>
						<FileButton
							variant="secondary"
							disabled={disabled}
							accept={VIDEO_TYPES}
							onPick={(file) => upload("videos", file)}
						>
							<AppIcon name="play" />
							{text("client.editor-media.add-video")}
						</FileButton>
					</>
				) : undefined
			}
		>
			<div className="grid gap-4">
				{props.uploading ? (
					<Notice
						tone="info"
						icon={<AppIcon name="refresh-cw" />}
						title={text("client.notices.uploading-title")}
					>
						{text("client.notices.uploading-body")}
					</Notice>
				) : null}
				{error === undefined ? null : (
					<Notice tone="danger" icon={<AppIcon name="circle-alert" />}>
						{error}
					</Notice>
				)}
				{assets.length === 0 ? (
					<EmptyState
						icon={<AppIcon size="lg" name="image" />}
						title={text("client.editor-media.empty-title")}
						description={
							props.canUpload ? text("client.editor-media.empty-description") : undefined
						}
					/>
				) : (
					<ManagedAssetProvider
						assets={collectManagedAssetLocators(assets.map(({ asset }) => asset))}
					>
						<ul className="flex flex-wrap gap-3">
							{assets.map(({ kind, asset }, index) => (
								<li
									key={JSON.stringify([asset, kind, index])}
									className={kind === "videos" ? "relative w-full" : "relative"}
								>
									<MediaPreview
										kind={kind}
										asset={asset}
										label={text(
											kind === "images" ? "client.media.image-label" : "client.media.video-label",
											{ index: index + 1, label: props.label },
										)}
									/>
									<IconButton
										size="sm"
										tone="filled"
										disabled={disabled}
										className="absolute top-1 right-1"
										onClick={() => props.onRemove(kind, asset)}
										label={text("client.editor-media.remove", {
											index: index + 1,
											kind: kind === "images" ? "image" : "video",
										})}
									>
										<AppIcon name="x" size="sm" />
									</IconButton>
								</li>
							))}
						</ul>
					</ManagedAssetProvider>
				)}
				{props.canUpload ? (
					<p className="text-label text-text-muted">{text("client.editor-media.limits")}</p>
				) : (
					<Notice
						tone="info"
						icon={<AppIcon name="info" />}
						title={text("client.editor-media.pro-title")}
					>
						{assets.length === 0 ? null : text("client.editor-media.pro-body")}
					</Notice>
				)}
			</div>
		</EditorSheet>
	);
}
