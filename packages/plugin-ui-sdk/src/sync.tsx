import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import clsx from "clsx";
import { type ImgHTMLAttributes, type ReactNode, useState } from "react";

import { AppIcon } from "./icon";
import { entityMonogram, type FieldSyncState, type SyncReason } from "./sync-state";

export {
	entityMonogram,
	fieldSyncState,
	type SyncReason,
	isTitleProvisional,
	isEnrichmentActive,
	type FieldSyncState,
} from "./sync-state";

export const SETTLE_RING_DURATION_MS = 900;

/** `logo` shows the whole picture with room around it, on a tile dark artwork stands out from. */
type ArtFit = "logo" | "cover" | "contain";

export const artworkFit = (shape: null | string | undefined): ArtFit =>
	shape === "logo" ? "logo" : "cover";

type ArtShape = "circle" | "square" | "rounded";

const reasonBackground = (reason: SyncReason) =>
	reason === "translating" ? "bg-translate" : "bg-info";

const fitClassNames: Record<ArtFit, string> = {
	cover: "object-cover",
	contain: "object-contain",
	logo: "object-contain p-[8%]",
};

const shapeClassNames: Record<ArtShape, string> = {
	rounded: "rounded-lg",
	circle: "rounded-full",
	square: "rounded-none",
};

const shapeClassName = (shape: ArtShape | undefined) =>
	shape === undefined ? undefined : shapeClassNames[shape];

export function SyncPip(props: {
	readonly reason: SyncReason;
	readonly className?: string | undefined;
}) {
	return (
		<span
			aria-hidden="true"
			className={clsx(
				"inline-block size-1.5 shrink-0 rounded-full animate-sync-pulse motion-reduce:animate-none",
				reasonBackground(props.reason),
				props.className,
			)}
		/>
	);
}

export function TranslationChip() {
	const t = useT();
	return (
		<span className="inline-flex items-center gap-1.5 rounded-pill border border-border bg-surface-2 px-2.5 py-1 font-ui text-label text-text-muted">
			<span className="text-translate">
				<AppIcon size="xs" name="globe" />
			</span>
			{t(kernelMessage("ui.sync.translating"))}
		</span>
	);
}

export function SettleHighlight(props: {
	readonly children: ReactNode;
	readonly className?: string | undefined;
	readonly reason: undefined | SyncReason;
}) {
	return (
		<div
			className={clsx(
				props.className,
				props.reason === "populating" &&
					"animate-settle-ring [--settle-ring-color:var(--info)] motion-reduce:animate-none",
				props.reason === "translating" &&
					"animate-settle-ring [--settle-ring-color:var(--translate)] motion-reduce:animate-none",
			)}
		>
			{props.children}
		</div>
	);
}

export function SyncCountLine(props: {
	readonly populating: number;
	readonly translating: number;
}) {
	const t = useT();
	if (props.populating === 0 && props.translating === 0) {
		return null;
	}
	return (
		<span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
			{props.populating > 0 ? (
				<span className="inline-flex items-center gap-1.5">
					<SyncPip reason="populating" />
					{t(kernelMessage("ui.sync.populating-count", { count: props.populating }))}
				</span>
			) : null}
			{props.translating > 0 ? (
				<span className="inline-flex items-center gap-1.5">
					<SyncPip reason="translating" />
					{t(kernelMessage("ui.sync.translating-count", { count: props.translating }))}
				</span>
			) : null}
		</span>
	);
}

export const entityArtworkClassName = (layout: "grid" | "list", compact = false) => {
	if (layout === "grid") {
		return "aspect-3/4 w-full rounded-lg";
	}
	return compact ? "h-24 w-16 rounded-sm" : "h-16 w-11 rounded-sm";
};

type ArtPlaceholderProps = {
	readonly monogram: string;
	readonly state: FieldSyncState;
	/** Shown instead of the monogram, such as for an entity whose identity is withheld. */
	readonly icon?: string | undefined;
};

type ArtImageProps = {
	readonly fit?: ArtFit | undefined;
	readonly sizes?: ImgHTMLAttributes<HTMLImageElement>["sizes"];
	readonly srcSet?: ImgHTMLAttributes<HTMLImageElement>["srcSet"];
	readonly loading?: ImgHTMLAttributes<HTMLImageElement>["loading"];
	readonly referrerPolicy?: ImgHTMLAttributes<HTMLImageElement>["referrerPolicy"];
};

export function EntityArtWell(
	props: ArtImageProps &
		ArtPlaceholderProps & {
			readonly className: string;
			readonly url: string | undefined;
			readonly shape?: ArtShape | undefined;
		},
) {
	const [failedUrl, setFailedUrl] = useState<string>();
	if (props.url !== undefined && failedUrl !== props.url) {
		return (
			<div
				className={clsx(
					props.className,
					"grid grid-cols-[100%] grid-rows-[100%] place-items-center overflow-hidden *:col-start-1 *:row-start-1",
					props.fit === "logo" ? "border border-border-card bg-logo-tile" : "bg-surface-2",
					shapeClassName(props.shape),
				)}
			>
				<ArtImage {...props} url={props.url} key={props.url} onError={setFailedUrl} />
			</div>
		);
	}
	return (
		<div
			className={clsx(
				props.className,
				"relative isolate grid place-items-center overflow-hidden bg-surface-2",
				shapeClassName(props.shape),
			)}
		>
			<ArtPlaceholder {...props} />
			{props.state === "pending" && (
				<SyncPip reason="populating" className="absolute top-1 right-1" />
			)}
		</div>
	);
}

function ArtPlaceholder(props: ArtPlaceholderProps) {
	return props.icon === undefined ? (
		<span
			aria-hidden="true"
			className={clsx(
				"font-semibold text-heading",
				props.state === "pending" ? "text-text-muted/40" : "text-text-muted",
			)}
		>
			{entityMonogram(props.monogram)}
		</span>
	) : (
		<AppIcon size="lg" name={props.icon} className="text-text-muted" />
	);
}

/** Fades a picture in over its placeholder; one the browser already holds is simply there. */
function ArtImage(
	props: ArtImageProps &
		ArtPlaceholderProps & { readonly url: string; readonly onError: (url: string) => void },
) {
	const [state, setState] = useState<"held" | "arrived" | "waiting">("waiting");
	return (
		<>
			{state === "waiting" && <ArtPlaceholder {...props} />}
			<img
				alt=""
				src={props.url}
				sizes={props.sizes}
				srcSet={props.srcSet}
				loading={props.loading ?? "lazy"}
				referrerPolicy={props.referrerPolicy}
				onError={() => props.onError(props.url)}
				onLoad={() => setState((current) => (current === "held" ? current : "arrived"))}
				ref={(node) => {
					if (node?.complete === true) {
						setState((current) => (current === "waiting" ? "held" : current));
					}
				}}
				className={clsx(
					"size-full",
					fitClassNames[props.fit ?? "cover"],
					state === "waiting" && "opacity-0",
					state === "arrived" && "animate-appear",
				)}
			/>
		</>
	);
}
