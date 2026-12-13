import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { IconButton } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import {
	type CSSProperties,
	type KeyboardEvent,
	type PointerEvent,
	type ReactNode,
	useEffect,
	useId,
	useRef,
} from "react";

import { useStableHandler } from "#/modules/ui/use-stable-handler";

import { landPath } from "./land";

const WORLD = 1000;
const ASPECT = 16 / 9;
const MAX_LATITUDE = 85.05112878;
const TAP_DISTANCE = 6;
const PAN_STEP = 0.15;
export const MAX_ZOOM = 128;
export const FOCUS_ZOOM = 32;

export type MapView = MapPoint & { readonly zoom: number };
export type MapPoint = { readonly x: number; readonly y: number };
export type Coordinates = { readonly latitude: number; readonly longitude: number };

const clamp = (value: number, minimum: number, maximum: number) =>
	Math.min(maximum, Math.max(minimum, value));

export const project = ({ latitude, longitude }: Coordinates): MapPoint => {
	const radians = (clamp(latitude, -MAX_LATITUDE, MAX_LATITUDE) * Math.PI) / 180;
	return {
		x: ((longitude + 180) / 360) * WORLD,
		y: ((1 - Math.log(Math.tan(Math.PI / 4 + radians / 2)) / Math.PI) / 2) * WORLD,
	};
};

export const unproject = ({ x, y }: MapPoint): Coordinates => ({
	longitude: (x / WORLD) * 360 - 180,
	latitude: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / WORLD))) * 180) / Math.PI,
});

const viewSize = (zoom: number) => ({ width: WORLD / zoom, height: WORLD / zoom / ASPECT });

export const clampView = (view: MapView): MapView => {
	const zoom = clamp(view.zoom, 1, MAX_ZOOM);
	const { width, height } = viewSize(zoom);
	return {
		zoom,
		x: clamp(view.x, width / 2, WORLD - width / 2),
		y: clamp(view.y, height / 2, WORLD - height / 2),
	};
};

export const worldView: MapView = clampView({ zoom: 1, x: WORLD / 2, y: WORLD / 2 });

export const focusView = (point: MapPoint, zoom: number) => clampView({ ...point, zoom });

export const fitView = (points: readonly MapPoint[], maximumZoom: number): MapView => {
	if (points.length === 0) {
		return worldView;
	}
	const xs = points.map(({ x }) => x);
	const ys = points.map(({ y }) => y);
	const [left, right, top, bottom] = [
		Math.min(...xs),
		Math.max(...xs),
		Math.min(...ys),
		Math.max(...ys),
	];
	const zoom = Math.min(
		maximumZoom,
		WORLD / Math.max((right - left) * 1.4, Number.EPSILON),
		WORLD / ASPECT / Math.max((bottom - top) * 1.4, Number.EPSILON),
	);
	return clampView({ zoom, x: (left + right) / 2, y: (top + bottom) / 2 });
};

export const isVisible = (view: MapView, point: MapPoint) => {
	const { width, height } = viewSize(view.zoom);
	return Math.abs(point.x - view.x) <= width / 2 && Math.abs(point.y - view.y) <= height / 2;
};

export const visibleWidth = (view: MapView) => viewSize(view.zoom).width;

export const overlayPosition = (view: MapView, point: MapPoint): CSSProperties => {
	const { width, height } = viewSize(view.zoom);
	return {
		left: `${((point.x - view.x + width / 2) / width) * 100}%`,
		top: `${((point.y - view.y + height / 2) / height) * 100}%`,
	};
};

const zoomAround = (view: MapView, zoom: number, anchor: MapPoint): MapView => {
	const next = clamp(zoom, 1, MAX_ZOOM);
	const ratio = view.zoom / next;
	return clampView({
		zoom: next,
		x: anchor.x + (view.x - anchor.x) * ratio,
		y: anchor.y + (view.y - anchor.y) * ratio,
	});
};

const graticuleStep = (zoom: number) => {
	if (zoom >= 48) {
		return 1;
	}
	if (zoom >= 12) {
		return 5;
	}
	return zoom >= 3 ? 10 : 30;
};

const graticule = (view: MapView) => {
	const step = graticuleStep(view.zoom);
	const { width, height } = viewSize(view.zoom);
	const segments: string[] = [];
	for (let longitude = -180 + step; longitude < 180; longitude += step) {
		const { x } = project({ longitude, latitude: 0 });
		if (Math.abs(x - view.x) <= width / 2) {
			segments.push(`M${x} 0V${WORLD}`);
		}
	}
	for (let latitude = -90 + step; latitude < 90; latitude += step) {
		const { y } = project({ latitude, longitude: 0 });
		if (Math.abs(y - view.y) <= height / 2) {
			segments.push(`M0 ${y}H${WORLD}`);
		}
	}
	return segments.join("");
};

type Gesture = {
	travelled: number;
	readonly pointers: Map<number, { readonly x: number; readonly y: number }>;
};

export function MapMark(props: { readonly className?: string }) {
	return (
		<svg aria-hidden="true" viewBox="0 0 24 32" className={clsx("h-8 w-6", props.className)}>
			<path
				strokeWidth={1.5}
				className="fill-accent stroke-accent-ink"
				d="M12 1C6 1 1.5 5.4 1.5 11.2 1.5 18.8 12 31 12 31s10.5-12.2 10.5-19.8C22.5 5.4 18 1 12 1Z"
			/>
			<circle r={4} cx={12} cy={11} className="fill-accent-ink" />
		</svg>
	);
}

export function MapSurface(props: {
	readonly label: Text;
	readonly view: MapView;
	readonly keysHint: Text;
	readonly crosshair?: boolean;
	readonly children?: ReactNode;
	readonly onViewChange: (view: MapView) => void;
	readonly onTap?: undefined | ((point: MapPoint) => void);
}) {
	const t = useT();
	const hintId = useId();
	const surface = useRef<HTMLDivElement>(null);
	const gesture = useRef<Gesture>({ travelled: 0, pointers: new Map() });
	const { width, height } = viewSize(props.view.zoom);

	const toWorld = (clientX: number, clientY: number): MapPoint | undefined => {
		const rect = surface.current?.getBoundingClientRect();
		if (rect === undefined || rect.width === 0 || rect.height === 0) {
			return undefined;
		}
		const { view } = props;
		const size = viewSize(view.zoom);
		return {
			x: view.x - size.width / 2 + ((clientX - rect.left) / rect.width) * size.width,
			y: view.y - size.height / 2 + ((clientY - rect.top) / rect.height) * size.height,
		};
	};

	const wheel = useStableHandler((event: WheelEvent) => {
		if (!event.ctrlKey && !event.metaKey) {
			return;
		}
		event.preventDefault();
		const anchor = toWorld(event.clientX, event.clientY);
		if (anchor !== undefined) {
			props.onViewChange(
				zoomAround(props.view, props.view.zoom * Math.exp(-event.deltaY * 0.01), anchor),
			);
		}
	});

	useEffect(() => {
		const element = surface.current;
		element?.addEventListener("wheel", wheel, { passive: false });
		return () => element?.removeEventListener("wheel", wheel);
	}, [wheel]);

	const pointerDown = (event: PointerEvent<HTMLDivElement>) => {
		if (event.button !== 0) {
			return;
		}
		event.currentTarget.setPointerCapture(event.pointerId);
		if (gesture.current.pointers.size === 0) {
			gesture.current.travelled = 0;
		}
		gesture.current.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
	};

	const pointerMove = (event: PointerEvent<HTMLDivElement>) => {
		const { pointers } = gesture.current;
		const previous = pointers.get(event.pointerId);
		const rect = surface.current?.getBoundingClientRect();
		if (previous === undefined || rect === undefined || rect.width === 0) {
			return;
		}
		const others = [...pointers].filter(([id]) => id !== event.pointerId).map(([, at]) => at);
		const current = { x: event.clientX, y: event.clientY };
		pointers.set(event.pointerId, current);
		gesture.current.travelled += Math.hypot(current.x - previous.x, current.y - previous.y);
		const { view, onViewChange } = props;
		const other = others.at(0);
		if (other === undefined) {
			const scale = viewSize(view.zoom).width / rect.width;
			onViewChange(
				clampView({
					...view,
					x: view.x - (current.x - previous.x) * scale,
					y: view.y - (current.y - previous.y) * scale,
				}),
			);
			return;
		}
		const before = Math.hypot(previous.x - other.x, previous.y - other.y);
		const after = Math.hypot(current.x - other.x, current.y - other.y);
		const anchor = toWorld((current.x + other.x) / 2, (current.y + other.y) / 2);
		if (before > 0 && anchor !== undefined) {
			onViewChange(zoomAround(view, (view.zoom * after) / before, anchor));
		}
	};

	const pointerUp = (event: PointerEvent<HTMLDivElement>) => {
		const { pointers, travelled } = gesture.current;
		const single = pointers.size === 1;
		pointers.delete(event.pointerId);
		if (single && travelled < TAP_DISTANCE && props.onTap !== undefined) {
			const point = toWorld(event.clientX, event.clientY);
			if (point !== undefined) {
				props.onTap(point);
			}
		}
	};

	const pointerCancel = (event: PointerEvent<HTMLDivElement>) => {
		gesture.current.pointers.delete(event.pointerId);
	};

	const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		const { view } = props;
		const pan = (dx: number, dy: number) =>
			props.onViewChange(clampView({ ...view, x: view.x + dx * width, y: view.y + dy * height }));
		const actions: Readonly<Partial<Record<string, () => void>>> = {
			ArrowUp: () => pan(0, -PAN_STEP),
			ArrowDown: () => pan(0, PAN_STEP),
			ArrowLeft: () => pan(-PAN_STEP, 0),
			ArrowRight: () => pan(PAN_STEP, 0),
			"+": () => props.onViewChange(zoomAround(view, view.zoom * 2, view)),
			"=": () => props.onViewChange(zoomAround(view, view.zoom * 2, view)),
			"-": () => props.onViewChange(zoomAround(view, view.zoom / 2, view)),
		};
		const tap = props.onTap;
		const action =
			event.key === "Enter" && tap !== undefined
				? () => tap({ x: view.x, y: view.y })
				: actions[event.key];
		if (action !== undefined && event.target === event.currentTarget) {
			event.preventDefault();
			action();
		}
	};

	return (
		<div className="relative aspect-video w-full overflow-hidden rounded-lg border border-border-card bg-info-soft">
			<div
				tabIndex={0}
				ref={surface}
				role="application"
				onKeyDown={keyDown}
				onPointerUp={pointerUp}
				aria-label={props.label}
				aria-describedby={hintId}
				onPointerDown={pointerDown}
				onPointerMove={pointerMove}
				onPointerCancel={pointerCancel}
				className={clsx(
					"group/map absolute inset-0 touch-none select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus",
					props.onTap === undefined ? "cursor-grab" : "cursor-crosshair",
				)}
			>
				<svg
					aria-hidden="true"
					className="size-full"
					preserveAspectRatio="xMidYMid slice"
					viewBox={`${props.view.x - width / 2} ${props.view.y - height / 2} ${width} ${height}`}
				>
					<path
						fill="none"
						d={graticule(props.view)}
						className="stroke-info/20"
						vectorEffect="non-scaling-stroke"
					/>
					<path
						d={landPath}
						strokeWidth={1}
						strokeLinejoin="round"
						vectorEffect="non-scaling-stroke"
						className="fill-surface stroke-border-strong"
					/>
				</svg>
				{props.crosshair === true && (
					<span
						aria-hidden="true"
						className="pointer-events-none absolute top-1/2 left-1/2 hidden size-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-accent group-focus-visible/map:block"
					/>
				)}
			</div>
			<span id={hintId} className="sr-only">
				{props.keysHint}
			</span>
			{props.children}
			<div className="absolute end-2 top-2 flex flex-col overflow-hidden rounded-md border border-border bg-raised shadow-sm">
				<IconButton
					size="sm"
					disabled={props.view.zoom >= MAX_ZOOM}
					label={t(kernelMessage("client.map.zoom-in"))}
					onClick={() =>
						props.onViewChange(zoomAround(props.view, props.view.zoom * 2, props.view))
					}
				>
					<AppIcon name="plus" />
				</IconButton>
				<IconButton
					size="sm"
					disabled={props.view.zoom <= 1}
					label={t(kernelMessage("client.map.zoom-out"))}
					onClick={() =>
						props.onViewChange(zoomAround(props.view, props.view.zoom / 2, props.view))
					}
				>
					<AppIcon name="minus" />
				</IconButton>
			</div>
		</div>
	);
}
