import { Toast as BaseToast } from "@base-ui/react/toast";
import type { RatingScale } from "@ryot-io/contract/modules/events/rating-scale";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import clsx from "clsx";
import { useLayoutEffect, useRef, useState } from "react";

import { Button, IconButton } from "./button";
import { AppIcon } from "./icon";
import { QuickRating } from "./rating";
import { TextField } from "./text-field";

export type ActivityTrayEntry = {
	readonly id: string;
	readonly title: Text;
	readonly source: string;
	readonly status: string;
	readonly tone: ActivityTone;
	readonly detail?: Text | undefined;
	/** Shows only the title; the source and status stay available to assistive technology. */
	readonly brief?: boolean | undefined;
	readonly timeout?: number | undefined;
	readonly date?: undefined | ActivityDate;
	readonly action?: undefined | ActivityAction;
	readonly rating?: undefined | ActivityRating;
	readonly onDismiss?: undefined | (() => void);
	/** Called as a person starts and stops interacting, so the entry can wait for them. */
	readonly onHold?: undefined | ((held: boolean) => void);
	readonly actions?: undefined | readonly ActivityAction[];
};

type ActivityTone = "error" | "pending" | "success" | "warning";

type ActivityAction = {
	readonly label: Text;
	readonly onClick: () => void;
	readonly disabled?: boolean | undefined;
};

type ActivityDate = {
	readonly label: Text;
	readonly latest: string;
	readonly disabled: boolean;
	readonly onSave: (calendarDate: string) => void;
};

type ActivityRating = {
	readonly disabled: boolean;
	readonly scale: RatingScale;
	readonly value: null | number;
	readonly onChange: (rating: number) => void;
};

const toneClasses = {
	error: "text-danger",
	success: "text-success",
	warning: "text-warning",
	pending: "text-text-muted",
} as const satisfies Record<ActivityTone, string>;

const markerClasses = {
	error: "bg-danger",
	warning: "bg-warning",
	pending: "animate-pulse bg-text-muted motion-reduce:animate-none",
} as const satisfies Record<Exclude<ActivityTone, "success">, string>;

export type ActivityTrayProps = {
	readonly label: Text;
	readonly compact: boolean;
	readonly announcement: string;
	readonly entries: ReadonlyArray<ActivityTrayEntry>;
	/** The screen edge a compact tray keeps to, and how far it stays from it. */
	readonly edge: { readonly inset: number; readonly side: "top" | "bottom" };
};

/** What keeps an entry waiting: it goes on until none of these is left. */
type Hold = "focus" | "picking" | "pointer";

export function ActivityTray(props: ActivityTrayProps) {
	return (
		<BaseToast.Provider timeout={0} limit={Number.POSITIVE_INFINITY}>
			<ActivityToasts {...props} />
		</BaseToast.Provider>
	);
}

function FollowUps(props: {
	readonly entry: ActivityTrayEntry;
	readonly onPicking: (picking: boolean) => void;
}) {
	const { entry, onPicking } = props;
	const t = useT();
	const { date, rating, actions = [] } = entry;
	/** The day being picked, or `undefined` while none is. */
	const [day, setDay] = useState<string>();
	if (date === undefined && rating === undefined && actions.length === 0) {
		return null;
	}
	return (
		<div className="flex flex-col gap-1.5">
			{rating === undefined ? null : <QuickRating {...rating} />}
			{day !== undefined && date !== undefined ? (
				<form
					className="flex items-center gap-2"
					onSubmit={(event) => {
						event.preventDefault();
						setDay(undefined);
						onPicking(false);
						date.onSave(day);
					}}
				>
					<TextField
						required
						autoFocus
						type="date"
						value={day}
						max={date.latest}
						aria-label={date.label}
						onChange={(event) => setDay(event.currentTarget.value)}
					/>
					<Button size="sm" type="submit" disabled={day === ""}>
						{t(kernelMessage("common.action.save"))}
					</Button>
				</form>
			) : (
				<div className="flex flex-wrap gap-x-4 gap-y-1">
					{date === undefined ? null : (
						<Button
							variant="link"
							disabled={date.disabled}
							onClick={() => {
								setDay(date.latest);
								onPicking(true);
							}}
						>
							{date.label}
						</Button>
					)}
					{actions.map((action) => (
						<Button
							variant="link"
							key={action.label}
							onClick={action.onClick}
							disabled={action.disabled}
						>
							{action.label}
						</Button>
					))}
				</div>
			)}
		</div>
	);
}

function ActivityToasts(props: ActivityTrayProps) {
	const { side, inset } = props.edge;
	const { add, close, update, toasts } = BaseToast.useToastManager<ActivityTrayEntry>();
	const entries = useRef(props.entries);
	const shown = useRef(new Map<string, number | undefined>());
	useLayoutEffect(() => {
		entries.current = props.entries;
		const current = new Set(props.entries.map((entry) => entry.id));
		for (const id of shown.current.keys()) {
			if (!current.has(id)) {
				shown.current.delete(id);
				close(id);
			}
		}
		for (const entry of props.entries) {
			const timeout = entry.timeout ?? 0;
			if (shown.current.has(entry.id)) {
				update(entry.id, {
					data: entry,
					...(shown.current.get(entry.id) === entry.timeout ? {} : { timeout }),
				});
			} else {
				add({
					timeout,
					data: entry,
					id: entry.id,
					onClose: () =>
						entries.current.find((candidate) => candidate.id === entry.id)?.onDismiss?.(),
				});
			}
			shown.current.set(entry.id, entry.timeout);
		}
	}, [add, close, update, props.entries]);
	return (
		<BaseToast.Viewport
			aria-live="off"
			render={<section />}
			aria-label={props.label}
			style={{ [side === "top" ? "paddingTop" : "paddingBottom"]: inset + 12 }}
			className={clsx(
				"pointer-events-none fixed z-40 flex flex-col",
				props.compact
					? clsx("inset-x-0 px-3", side === "top" ? "top-0" : "bottom-0")
					: "right-4 bottom-4 w-90 max-w-[calc(100vw-2rem)]",
			)}
		>
			<p aria-live="polite" aria-atomic="true" className="sr-only">
				{props.announcement}
			</p>
			<div className="flex max-h-[60vh] flex-col-reverse gap-2 overflow-y-auto">
				{toasts.map((toast) =>
					toast.data === undefined ? null : (
						<Toast
							toast={toast}
							key={toast.id}
							entry={toast.data}
							away={side === "top" ? "up" : "down"}
						/>
					),
				)}
			</div>
		</BaseToast.Viewport>
	);
}

function Toast(props: {
	readonly away: "up" | "down";
	readonly entry: ActivityTrayEntry;
	readonly toast: BaseToast.Root.ToastObject<ActivityTrayEntry>;
}) {
	const t = useT();
	const { entry } = props;
	const holds = useRef<ReadonlySet<Hold>>(new Set());
	const hold = (next: ReadonlySet<Hold>) => {
		holds.current = next;
		entry.onHold?.(next.size > 0);
	};
	const start = (reason: Hold) => hold(new Set([...holds.current, reason]));
	const stop = (...reasons: readonly Hold[]) =>
		hold(new Set([...holds.current].filter((held) => !reasons.includes(held))));
	return (
		<BaseToast.Root
			role="article"
			toast={props.toast}
			aria-modal={undefined}
			onFocus={() => start("focus")}
			onPointerLeave={() => stop("pointer")}
			onPointerEnter={() => start("pointer")}
			swipeDirection={entry.onDismiss === undefined ? [] : [props.away, "right"]}
			onBlur={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget)) {
					stop("focus");
				}
			}}
			render={
				<article
					aria-label={t(
						kernelMessage("ui.activity-tray.entry", { title: entry.title, source: entry.source }),
					)}
				/>
			}
			className="pointer-events-auto flex w-full translate-x-(--toast-swipe-movement-x) translate-y-(--toast-swipe-movement-y) gap-3 rounded-xl border border-border-card bg-raised p-3 text-body text-text shadow-raised transition-[opacity,translate] duration-200 data-ending-style:opacity-0 data-starting-style:translate-y-2 data-starting-style:opacity-0 data-swiping:transition-none motion-reduce:transition-none"
		>
			{entry.tone === "success" ? (
				<AppIcon size="md" name="check" className="mt-0.5 shrink-0 text-success" />
			) : (
				<span
					aria-hidden="true"
					className={clsx("mt-1.5 size-2 shrink-0 rounded-full", markerClasses[entry.tone])}
				/>
			)}
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				{entry.brief ? null : (
					<p className="truncate text-label font-medium text-text-muted">{entry.source}</p>
				)}
				<p className="font-medium break-words">{entry.title}</p>
				<p className={entry.brief ? "sr-only" : toneClasses[entry.tone]}>{entry.status}</p>
				{entry.detail === undefined ? null : (
					<p className="text-label text-text-muted">{entry.detail}</p>
				)}
				{entry.action === undefined ? null : (
					<div className="mt-1.5">
						<Button size="sm" variant="secondary" onClick={entry.action.onClick}>
							{entry.action.label}
						</Button>
					</div>
				)}
				<FollowUps
					entry={entry}
					// The focused field goes away with the form, without telling anyone it lost focus.
					onPicking={(picking) => (picking ? start("picking") : stop("picking", "focus"))}
				/>
			</div>
			{entry.onDismiss === undefined ? null : (
				<IconButton
					size="sm"
					className="-mt-1 -mr-1"
					onClick={entry.onDismiss}
					label={t(kernelMessage("ui.activity-tray.dismiss", { title: entry.title }))}
				>
					<AppIcon name="x" size="sm" />
				</IconButton>
			)}
		</BaseToast.Root>
	);
}
