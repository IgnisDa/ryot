import { formatDisplayText } from "@ryot-io/i18n/format";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	Button,
	DestructiveConfirmation,
	EmptyState,
	IconButton,
	LoadMoreButton,
	RowGroup,
	StatusMessage,
	SwitchRow,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import type { NotificationChannelSummary } from "@ryot-io/ryotql-recipes/notification-channels";
import clsx from "clsx";
import { useRef, useState } from "react";

import { DemoProtectionMessage } from "#/modules/demo-protection";
import { notificationChannelName } from "#/modules/notifications/channel-catalog";
import {
	notificationChannelDeleteConfirmation,
	notificationChannelDetail,
} from "#/modules/notifications/presentation";
import { NotificationTestOutcome } from "#/modules/notifications/test-outcome";
import { NotificationTypesDialog } from "#/modules/notifications/types-dialog";
import { useIsDesktop } from "#/modules/shell/breakpoint";
import { LoadErrorState } from "#/modules/ui/load-error-state";

export const NOTIFICATION_CHANNELS_LOAD_ERROR = {
	title: kernelMessage("client.notifications.load-error.title"),
	detail: kernelMessage("client.notifications.load-error.detail"),
};

export type NotificationChannelListState =
	| { readonly status: "empty" }
	| { readonly status: "failed" }
	| {
			readonly status: "ready";
			readonly hasMore: boolean;
			readonly channels: readonly NotificationChannelSummary[];
	  };

type NotificationChannelsViewProps = {
	readonly nowMs: number;
	readonly onAdd: () => void;
	readonly isTesting: boolean;
	readonly onRetry: () => void;
	readonly isFetching?: boolean;
	readonly enabledCount: number;
	readonly onSendTest: () => void;
	readonly onShowMore: () => void;
	readonly isDemoProtected: boolean;
	readonly isFetchingNextPage: boolean;
	readonly onDelete: (id: string) => void;
	readonly testDetail: string | undefined;
	readonly deleteFailedId: string | undefined;
	readonly state: NotificationChannelListState;
	readonly pendingChannelId: string | undefined;
	readonly testNotificationId: string | undefined;
	readonly onToggle: (id: string, isDisabled: boolean) => void;
};

export function NotificationChannelsView(props: NotificationChannelsViewProps) {
	const buttonWidth = useIsDesktop() ? "auto" : "full";
	const t = useT();
	if (props.state.status === "failed") {
		return (
			<LoadErrorState
				onRetry={props.onRetry}
				title={t(NOTIFICATION_CHANNELS_LOAD_ERROR.title)}
				detail={t(NOTIFICATION_CHANNELS_LOAD_ERROR.detail)}
			/>
		);
	}
	const ready = props.state.status === "ready" ? props.state : undefined;
	return (
		<div className="flex flex-col gap-6 pb-4">
			<p className="text-body leading-6 text-text-muted">
				{t(kernelMessage("client.notifications.intro"))}
			</p>
			{props.isDemoProtected ? <DemoProtectionMessage /> : null}
			{ready === undefined ? null : (
				<Button
					type="button"
					variant="primary"
					width={buttonWidth}
					onClick={props.onAdd}
					className="sm:self-start"
					disabled={props.isDemoProtected}
				>
					<AppIcon name="plus" className="text-accent-ink" />
					{t(kernelMessage("client.notifications.add"))}
				</Button>
			)}
			{ready === undefined ? (
				<EmptyState
					icon={<AppIcon size="lg" name="inbox" />}
					title={t(kernelMessage("client.notifications.empty.title"))}
					action={
						<Button
							type="button"
							variant="primary"
							width={buttonWidth}
							onClick={props.onAdd}
							disabled={props.isDemoProtected}
						>
							{t(kernelMessage("client.notifications.add"))}
						</Button>
					}
				/>
			) : (
				<div className="flex flex-col gap-2">
					<div className="flex items-center justify-between">
						<span className="text-label font-semibold text-text-muted">
							{t(kernelMessage("client.notifications.channels"))}
						</span>
						<Button
							type="button"
							variant="secondary"
							onClick={props.onSendTest}
							aria-label={t(kernelMessage("client.notifications.send-test-aria"))}
							disabled={props.isDemoProtected || props.isTesting || props.enabledCount === 0}
						>
							<AppIcon name="send" className="text-text" />
							{t(
								props.isTesting
									? kernelMessage("client.notifications.sending")
									: kernelMessage("client.notifications.send-test"),
							)}
						</Button>
					</div>
					{props.testDetail === undefined ? null : (
						<StatusMessage tone="error">{props.testDetail}</StatusMessage>
					)}
					{props.testNotificationId === undefined ? null : (
						<NotificationTestOutcome id={props.testNotificationId} />
					)}
					<RowGroup>
						{ready.channels.map((channel) => (
							<NotificationChannelRow
								key={channel.id}
								channel={channel}
								nowMs={props.nowMs}
								isDemoProtected={props.isDemoProtected}
								onDelete={() => props.onDelete(channel.id)}
								isPending={props.pendingChannelId === channel.id}
								deleteFailed={props.deleteFailedId === channel.id}
								onToggle={(isDisabled) => props.onToggle(channel.id, isDisabled)}
							/>
						))}
					</RowGroup>
					{ready.hasMore ? (
						<LoadMoreButton
							type="button"
							variant="ghost"
							onClick={props.onShowMore}
							disabled={props.isFetching}
							isFetchingNextPage={props.isFetchingNextPage}
							label={t(kernelMessage("client.notifications.show-more"))}
							className="self-start py-2 text-body font-medium text-accent-text"
							aria-label={t(kernelMessage("client.notifications.show-more-aria"))}
						/>
					) : null}
				</div>
			)}
		</div>
	);
}

function NotificationChannelRow(props: {
	readonly nowMs: number;
	readonly isPending: boolean;
	readonly onDelete: () => void;
	readonly deleteFailed: boolean;
	readonly isDemoProtected: boolean;
	readonly channel: NotificationChannelSummary;
	readonly onToggle: (isDisabled: boolean) => void;
}) {
	const t = useT();
	const formatters = useFormatters();
	const triggerRef = useRef<HTMLButtonElement>(null);
	const typesTriggerRef = useRef<HTMLButtonElement>(null);
	const [isConfirming, setIsConfirming] = useState(false);
	const [isChoosingTypes, setIsChoosingTypes] = useState(false);
	const name = formatDisplayText(t, notificationChannelName(props.channel.channel));

	return (
		<div className={clsx("flex items-center pr-4", props.channel.isDisabled && "opacity-70")}>
			<div className="min-w-0 flex-1">
				<SwitchRow
					title={name}
					checked={!props.channel.isDisabled}
					onChange={(checked) => props.onToggle(!checked)}
					disabled={props.isPending || props.isDemoProtected}
					description={notificationChannelDetail(t, formatters, props.channel, props.nowMs)}
				/>
			</div>
			<IconButton
				size="sm"
				ref={typesTriggerRef}
				onClick={() => setIsChoosingTypes(true)}
				disabled={props.isPending || props.isDemoProtected}
				label={t(kernelMessage("client.notifications.types.choose-aria", { name }))}
			>
				<AppIcon name="sliders-horizontal" />
			</IconButton>
			<IconButton
				size="sm"
				tone="danger"
				ref={triggerRef}
				onClick={() => setIsConfirming(true)}
				disabled={props.isPending || props.isDemoProtected}
				label={t(kernelMessage("client.notifications.delete-aria", { name }))}
			>
				<AppIcon name="trash-2" />
			</IconButton>
			{isChoosingTypes && (
				<NotificationTypesDialog
					channel={props.channel}
					triggerRef={typesTriggerRef}
					onClose={() => setIsChoosingTypes(false)}
				/>
			)}
			{isConfirming && (
				<DestructiveConfirmation
					triggerRef={triggerRef}
					pending={props.isPending}
					onConfirm={props.onDelete}
					onClose={() => setIsConfirming(false)}
					pendingLabel={t(kernelMessage("common.status.deleting"))}
					detail={notificationChannelDeleteConfirmation(t, props.channel)}
					actionLabel={t(kernelMessage("client.notifications.delete-action"))}
					title={t(kernelMessage("client.notifications.delete-title", { name }))}
					errorMessage={
						props.deleteFailed ? t(kernelMessage("client.notifications.delete-failed")) : undefined
					}
				/>
			)}
		</div>
	);
}
