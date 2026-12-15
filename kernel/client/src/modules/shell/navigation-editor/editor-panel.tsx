import type { ApplicationDestination } from "@ryot-io/contract/modules/applications/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	Badge,
	Button,
	buttonClassName,
	Disclosure,
	DisclosurePanel,
	DisclosureTrigger,
	IconButton,
	Notice,
	ReorderableList,
	Skeleton,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { Effect } from "effect";
import {
	cloneElement,
	type ComponentProps,
	isValidElement,
	type ReactNode,
	useEffect,
	useRef,
} from "react";

import { impactHaptic, selectionHaptic } from "#/modules/device/haptics";
import { type ArrangedDestination, TRACKERS_HREF } from "#/modules/shell/destinations";
import { groupByTracker } from "#/modules/shell/navigation-editor/draft";
import type { NavigationEditorState } from "#/modules/shell/navigation-editor/use-navigation-editor";

const ROW_HEIGHT = 56;

export type NavigationEditorSection = "add" | "shown";

export const navigationEditorSection = (search: {
	readonly section?: unknown;
}): undefined | NavigationEditorSection =>
	search.section === "shown" || search.section === "add" ? search.section : undefined;

export function NavigationEditorPanel(props: {
	readonly readOnly: boolean;
	readonly onAddTracker: () => void;
	readonly editor: NavigationEditorState;
	readonly initialSection: undefined | NavigationEditorSection;
}) {
	const t = useT();
	const scrollRef = useRef<HTMLDivElement>(null);
	const addRef = useRef<HTMLElement>(null);
	const { editor } = props;
	const ready = editor.isReady;
	const initialSection = props.initialSection;
	const { others, trackers } = groupByTracker(editor.addable);

	useEffect(() => {
		const scroller = scrollRef.current;
		const anchor = addRef.current;
		if (ready && initialSection === "add" && scroller !== null && anchor !== null) {
			scroller.scrollTop = anchor.offsetTop;
		}
	}, [initialSection, ready]);

	if (!ready) {
		return (
			<div aria-busy="true" className="flex min-h-0 flex-1 flex-col gap-2 px-3 pt-4.5">
				<Skeleton className="h-14" />
				<Skeleton className="h-14" />
				<Skeleton className="h-14" />
			</div>
		);
	}

	return (
		<div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
			<div className="flex flex-col gap-6 px-3 pt-4.5 pb-5">
				<EditorFeedback editor={editor} readOnly={props.readOnly} />
				<section className="flex flex-col gap-1.5">
					<h2 className="px-1 text-label font-semibold text-text-muted">
						{t(kernelMessage("client.shell.customize.shown"))}
					</h2>
					{editor.rows.length === 0 ? (
						<p className="px-1 text-label text-text-muted">
							{t(kernelMessage("client.shell.customize.empty-shown"))}
						</p>
					) : (
						<div className="overflow-hidden rounded-lg border border-border bg-raised">
							<ReorderableList
								items={editor.rows}
								scrollRef={scrollRef}
								itemHeight={ROW_HEIGHT}
								onReorder={editor.move}
								itemKey={(row) => row.key}
								itemLabel={(row) => rowName(t, row)}
								onPickUp={() => Effect.runFork(impactHaptic)}
								onDrop={() => Effect.runFork(selectionHaptic)}
								label={t(kernelMessage("client.shell.customize.shown"))}
								renderItem={({ item, index, handle }) => (
									<ShownRow
										row={item}
										handle={handle}
										readOnly={props.readOnly}
										onRemove={() => editor.remove(item.key)}
										isLast={index === editor.rows.length - 1}
									/>
								)}
							/>
						</div>
					)}
				</section>
				<section ref={addRef} className="flex flex-col gap-1.5">
					<h2 className="px-1 text-label font-semibold text-text-muted">
						{t(
							kernelMessage(
								trackers.length === 0
									? "client.shell.customize.available"
									: "client.shell.customize.trackers",
							),
						)}
					</h2>
					{editor.addable.length === 0 ? (
						<p className="px-1 text-label text-text-muted">
							{t(kernelMessage("client.shell.customize.empty-available"))}
						</p>
					) : (
						<AddableList
							onAdd={editor.add}
							readOnly={props.readOnly}
							destinations={trackers.length === 0 ? others : trackers}
						/>
					)}
					{trackers.length === 0 || others.length === 0 ? null : (
						<Disclosure className="mt-1.5 flex flex-col gap-1.5">
							<DisclosureTrigger
								variant="inline"
								className="self-start px-1 text-label font-semibold text-text-muted transition-colors duration-100 hover:text-text motion-reduce:transition-none"
							>
								{t(kernelMessage("client.shell.customize.more-pages"))}
							</DisclosureTrigger>
							<DisclosurePanel>
								<AddableList onAdd={editor.add} destinations={others} readOnly={props.readOnly} />
							</DisclosurePanel>
						</Disclosure>
					)}
				</section>
				<section className="flex flex-wrap gap-2">
					<Button
						size="sm"
						variant="secondary"
						disabled={props.readOnly}
						onClick={props.onAddTracker}
					>
						<AppIcon name="plus" />
						{t(kernelMessage("client.shell.customize.new-tracker"))}
					</Button>
					{editor.isDirty ? null : (
						<a href={TRACKERS_HREF} className={buttonClassName("ghost", "sm")}>
							<AppIcon name="list" />
							{t(kernelMessage("client.shell.customize.manage-trackers"))}
						</a>
					)}
				</section>
				{editor.canReset && !editor.canUndoReset && (
					<Button
						size="sm"
						variant="ghost"
						onClick={editor.reset}
						className="self-start"
						disabled={props.readOnly || editor.isSaving}
					>
						<AppIcon name="rotate-ccw" />
						{t(kernelMessage("client.shell.customize.reset"))}
					</Button>
				)}
			</div>
		</div>
	);
}

function EditorFeedback(props: {
	readonly readOnly: boolean;
	readonly editor: NavigationEditorState;
}) {
	const t = useT();
	const { editor } = props;
	if (editor.failure === "changed") {
		return (
			<Notice
				tone="warning"
				icon={<AppIcon name="circle-alert" />}
				title={t(kernelMessage("client.shell.customize.changed"))}
			>
				<div className="mt-2 flex flex-wrap gap-2">
					<Button size="sm" variant="secondary" onClick={editor.keepMine}>
						{t(kernelMessage("client.shell.customize.keep-mine"))}
					</Button>
					<Button size="sm" variant="ghost" onClick={editor.takeLatest}>
						{t(kernelMessage("client.shell.customize.use-latest"))}
					</Button>
				</div>
			</Notice>
		);
	}
	if (editor.failure === "failed") {
		return (
			<Notice tone="danger" icon={<AppIcon name="circle-alert" />}>
				{t(kernelMessage("client.shell.customize.save-failed"))}
			</Notice>
		);
	}
	if (editor.canUndoReset) {
		return (
			<Notice
				tone="success"
				icon={<AppIcon name="check" />}
				action={
					<Button
						size="sm"
						variant="ghost"
						onClick={editor.undoReset}
						disabled={props.readOnly || editor.isSaving}
					>
						{t(kernelMessage("client.shell.customize.undo"))}
					</Button>
				}
			>
				{t(kernelMessage("client.shell.customize.reset-done"))}
			</Notice>
		);
	}
	return null;
}

const rowName = (t: ReturnType<typeof useT>, row: ArrangedDestination) =>
	row.destination === null
		? t(kernelMessage("client.shell.customize.unavailable-name"))
		: formatDisplayText(t, row.destination.name);

function AddableList(props: {
	readonly readOnly: boolean;
	readonly onAdd: (key: string) => void;
	readonly destinations: readonly ApplicationDestination[];
}) {
	return (
		<ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-raised">
			{props.destinations.map((destination) => (
				<AddableRow
					key={destination.key}
					readOnly={props.readOnly}
					destination={destination}
					onAdd={() => props.onAdd(destination.key)}
				/>
			))}
		</ul>
	);
}

function AddableRow(props: {
	readonly readOnly: boolean;
	readonly onAdd: () => void;
	readonly destination: ApplicationDestination;
}) {
	const t = useT();
	const name = formatDisplayText(t, props.destination.name);
	return (
		<li className="flex h-14 items-center gap-3 pr-2 pl-4">
			<AppIcon name={props.destination.icon} className="shrink-0 text-text-muted" />
			<span className="min-w-0 flex-1 truncate text-body text-text">{name}</span>
			<IconButton
				onClick={props.onAdd}
				disabled={props.readOnly}
				label={t(kernelMessage("client.shell.customize.add-label", { name }))}
			>
				<AppIcon name="plus" className="text-accent-text" />
			</IconButton>
		</li>
	);
}

function ShownRow(props: {
	readonly isLast: boolean;
	readonly handle: ReactNode;
	readonly readOnly: boolean;
	readonly onRemove: () => void;
	readonly row: ArrangedDestination;
}) {
	const t = useT();
	const name = rowName(t, props.row);
	const handle =
		props.readOnly && isValidElement<ComponentProps<"button">>(props.handle)
			? cloneElement(props.handle, { disabled: true })
			: props.handle;
	return (
		<div
			className={clsx(
				"flex h-14 items-center gap-3 bg-raised pr-2 pl-1",
				!props.isLast && "border-b border-border",
			)}
		>
			{handle}
			<AppIcon
				name={props.row.destination?.icon ?? "circle-alert"}
				className={clsx(
					"shrink-0",
					props.row.destination === null ? "text-text-subtle" : "text-text",
				)}
			/>
			<span
				className={clsx(
					"min-w-0 flex-1 truncate text-body font-medium",
					props.row.destination === null ? "text-text-muted" : "text-text",
				)}
			>
				{name}
			</span>
			{props.row.destination === null && (
				<Badge size="sm" variant="warning" className="shrink-0">
					{t(kernelMessage("client.shell.customize.unavailable"))}
				</Badge>
			)}
			<IconButton
				onClick={props.onRemove}
				disabled={props.readOnly}
				label={t(kernelMessage("client.shell.customize.remove-label", { name }))}
			>
				<AppIcon name="minus" className="text-text-muted" />
			</IconButton>
		</div>
	);
}
