import type { TrackerLocation } from "@ryot-io/contract/modules/applications/trackers";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, Field, Notice, TextField } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Effect, type Fiber } from "effect";
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";

import {
	type Coordinates,
	FOCUS_ZOOM,
	focusView,
	isVisible,
	MapMark,
	type MapPoint,
	MapSurface,
	type MapView,
	overlayPosition,
	project,
	unproject,
	worldView,
} from "./map-surface";

type Locating = "idle" | "denied" | "locating" | "unavailable";
type Drafts = { readonly latitude: string; readonly longitude: string };

const LOCATE_TIMEOUT_MS = 20_000;
const LOCATE_MAXIMUM_AGE_MS = 60_000;
const ranges = { latitude: 90, longitude: 180 } as const;

const rounded = (value: number) => Math.round(value * 100_000) / 100_000;

const location = ({ latitude, longitude }: Coordinates): TrackerLocation => ({
	kind: "location",
	latitude: rounded(latitude),
	longitude: rounded(longitude),
});

const sameLocation = (left: undefined | TrackerLocation, right: undefined | TrackerLocation) =>
	left?.latitude === right?.latitude && left?.longitude === right?.longitude;

const drafts = (value: undefined | TrackerLocation): Drafts => ({
	latitude: value === undefined ? "" : String(value.latitude),
	longitude: value === undefined ? "" : String(value.longitude),
});

const readCoordinate = (text: string, range: number) => {
	const trimmed = text.trim().replace(",", ".");
	const value = Number(trimmed);
	return trimmed === "" || !Number.isFinite(value) || Math.abs(value) > range ? null : value;
};

const readDrafts = (current: Drafts): undefined | TrackerLocation => {
	const latitude = readCoordinate(current.latitude, ranges.latitude);
	const longitude = readCoordinate(current.longitude, ranges.longitude);
	return latitude === null || longitude === null ? undefined : location({ latitude, longitude });
};

const initialView = (value: undefined | TrackerLocation): MapView =>
	value === undefined ? worldView : focusView(project(value), FOCUS_ZOOM);

const currentPosition = (geolocation: Geolocation) =>
	Effect.callback<TrackerLocation, Exclude<Locating, "idle" | "locating">>((resume) => {
		geolocation.getCurrentPosition(
			(position) => resume(Effect.succeed(location(position.coords))),
			(error) =>
				resume(Effect.fail(error.code === error.PERMISSION_DENIED ? "denied" : "unavailable")),
			{ timeout: LOCATE_TIMEOUT_MS, maximumAge: LOCATE_MAXIMUM_AGE_MS },
		);
	});

export function LocationInput(props: {
	readonly disabled: boolean;
	readonly value: undefined | TrackerLocation;
	readonly onChange: (value: undefined | TrackerLocation) => void;
}) {
	const t = useT();
	const reduceMotion = useReducedMotion() === true;
	const [view, setView] = useState(() => initialView(props.value));
	const [text, setText] = useState(() => drafts(props.value));
	const [blurred, setBlurred] = useState({ latitude: false, longitude: false });
	const [seen, setSeen] = useState(props.value);
	const [locating, setLocating] = useState<Locating>("idle");
	const [wasDisabled, setWasDisabled] = useState(props.disabled);
	const [placed, setPlaced] = useState<undefined | TrackerLocation>(undefined);
	const request = useRef<undefined | Fiber.Fiber<void>>(undefined);
	const geolocation = "geolocation" in navigator ? navigator.geolocation : undefined;

	if (!sameLocation(seen, props.value)) {
		setSeen(props.value);
		if (!sameLocation(readDrafts(text), props.value)) {
			setText(drafts(props.value));
			setBlurred({ latitude: false, longitude: false });
		}
		if (props.value !== undefined && !isVisible(view, project(props.value))) {
			setView(focusView(project(props.value), Math.max(view.zoom, FOCUS_ZOOM)));
		}
	}

	if (wasDisabled !== props.disabled) {
		setWasDisabled(props.disabled);
		setLocating("idle");
	}

	useEffect(() => {
		if (props.disabled) {
			request.current?.interruptUnsafe();
		}
	}, [props.disabled]);

	useEffect(() => () => request.current?.interruptUnsafe(), []);

	const place = (point: MapPoint) => {
		if (!props.disabled) {
			const next = location(unproject(point));
			setText(drafts(next));
			setPlaced(next);
			props.onChange(next);
		}
	};

	const edit = (field: keyof Drafts, value: string) => {
		const next = { ...text, [field]: value };
		setText(next);
		const parsed = readDrafts(next);
		if (!sameLocation(parsed, props.value)) {
			props.onChange(parsed);
		}
		if (parsed !== undefined) {
			setPlaced(parsed);
			setView(focusView(project(parsed), Math.max(view.zoom, FOCUS_ZOOM)));
		}
	};

	const locate = () => {
		if (props.disabled || geolocation === undefined) {
			return;
		}
		request.current?.interruptUnsafe();
		setLocating("locating");
		request.current = Effect.runFork(
			currentPosition(geolocation).pipe(
				Effect.match({
					onFailure: setLocating,
					onSuccess: (next) => {
						setLocating("idle");
						setText(drafts(next));
						setPlaced(next);
						setView(focusView(project(next), Math.max(view.zoom, FOCUS_ZOOM)));
						props.onChange(next);
					},
				}),
			),
		);
	};

	const issue = (field: keyof Drafts) =>
		blurred[field] &&
		text[field].trim() !== "" &&
		readCoordinate(text[field], ranges[field]) === null
			? t(
					kernelMessage(
						field === "latitude"
							? "client.tracker-location.latitude-invalid"
							: "client.tracker-location.longitude-invalid",
						{ maximum: ranges[field], minimum: -ranges[field] },
					),
				)
			: undefined;

	const pin = props.value === undefined ? undefined : project(props.value);

	return (
		<div className="grid gap-3">
			<MapSurface
				view={view}
				onViewChange={setView}
				crosshair={!props.disabled}
				onTap={props.disabled ? undefined : place}
				label={t(kernelMessage("client.map.label"))}
				keysHint={t(
					kernelMessage(props.disabled ? "client.map.keys" : "client.tracker-location.keys"),
				)}
			>
				{pin !== undefined && isVisible(view, pin) && (
					<div
						aria-hidden="true"
						style={overlayPosition(view, pin)}
						className="pointer-events-none absolute -translate-x-1/2 -translate-y-full"
					>
						<motion.div
							key={`${pin.x}:${pin.y}`}
							animate={{ y: 0, opacity: 1 }}
							transition={{ damping: 18, type: "spring", stiffness: 420 }}
							initial={
								reduceMotion || !sameLocation(placed, props.value) ? false : { y: -12, opacity: 0 }
							}
						>
							<MapMark />
						</motion.div>
					</div>
				)}
			</MapSurface>
			<div className="grid grid-cols-2 gap-3">
				{(["latitude", "longitude"] as const).map((field) => (
					<Field
						key={field}
						error={issue(field)}
						label={t(
							kernelMessage(
								field === "latitude"
									? "client.tracker-location.latitude"
									: "client.tracker-location.longitude",
							),
						)}
					>
						{(control) => (
							<TextField
								{...control}
								autoComplete="off"
								inputMode="decimal"
								value={text[field]}
								disabled={props.disabled}
								className="w-full min-w-0 tabular-nums"
								onChange={(event) => edit(field, event.currentTarget.value)}
								onBlur={() => setBlurred((current) => ({ ...current, [field]: true }))}
							/>
						)}
					</Field>
				))}
			</div>
			{(geolocation !== undefined || props.value !== undefined) && (
				<div className="flex flex-wrap items-center gap-2">
					{geolocation !== undefined && (
						<Button
							size="sm"
							type="button"
							onClick={locate}
							variant="secondary"
							disabled={props.disabled}
							loading={locating === "locating"}
						>
							{t(kernelMessage("client.tracker-location.locate"))}
						</Button>
					)}
					{props.value !== undefined && (
						<Button
							size="sm"
							type="button"
							variant="ghost"
							disabled={props.disabled}
							onClick={() => {
								setText(drafts(undefined));
								props.onChange(undefined);
							}}
						>
							{t(kernelMessage("client.tracker-location.remove"))}
						</Button>
					)}
				</div>
			)}
			{locating === "denied" && (
				<Notice tone="warning" icon={<AppIcon name="circle-alert" />}>
					{t(kernelMessage("client.tracker-location.denied"))}
				</Notice>
			)}
			{locating === "unavailable" && (
				<Notice tone="danger" icon={<AppIcon name="circle-alert" />}>
					{t(kernelMessage("client.tracker-location.unavailable"))}
				</Notice>
			)}
		</div>
	);
}
