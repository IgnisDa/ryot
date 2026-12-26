import { usePluginIdentity, usePluginUserSettings } from "@ryot-io/plugin-client-sdk/react";
import { Button } from "@ryot-io/plugin-ui-sdk";
import { type RefObject, useRef, useState } from "react";

import type { MediaActivityProfile } from "../../../shared/media-activity-profiles";
import { PLUGIN_PACKAGE_ID } from "../../../shared/plugin-identity";
import { useMediaMessages } from "../../messages";
import { MediaReviewForm } from "../review";
import type { ReviewCompletion } from "../review-about";
import { type ActivityLogSubmission, useActivityLogSubmission } from "./queries";
import { MediaActivityLogSheet } from "./sheet";
import { isSubmitting } from "./state";

const reviewCompletion = (state: ActivityLogSubmission["state"]): undefined | ReviewCompletion => {
	if (state.status === "settled") {
		return state.outcome.status === "succeeded" ? "saved" : "failed";
	}
	return isSubmitting(state) ? "pending" : undefined;
};

export type ActivityLogOverlay = "log" | "review";

export function MediaActivityLogOverlay(props: {
	readonly entityId: string;
	readonly open: ActivityLogOverlay;
	readonly logger: MediaActivityProfile;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
	readonly onChange: (open: undefined | ActivityLogOverlay) => void;
}) {
	const log = useActivityLogSubmission();
	const close = () => props.onChange(undefined);
	return props.open === "log" ? (
		<MediaActivityLogSheet
			log={log}
			onClose={close}
			logger={props.logger}
			entityId={props.entityId}
			triggerRef={props.triggerRef}
			onReview={() => props.onChange("review")}
		/>
	) : (
		<MediaReviewForm
			onClose={close}
			logger={props.logger}
			entityId={props.entityId}
			triggerRef={props.triggerRef}
			completion={reviewCompletion(log.state)}
		/>
	);
}

export function MediaLogActivityButton(props: {
	readonly entityId: string;
	readonly logger: MediaActivityProfile;
	readonly onOpenChange?: (open: boolean) => void;
}) {
	usePluginUserSettings(usePluginIdentity(PLUGIN_PACKAGE_ID).pluginId);
	const text = useMediaMessages();
	const [open, setOpenState] = useState<ActivityLogOverlay>();
	const triggerRef = useRef<HTMLButtonElement>(null);
	const setOpen = (next: undefined | ActivityLogOverlay) => {
		setOpenState(next);
		props.onOpenChange?.(next !== undefined);
	};
	return (
		<>
			<Button variant="link" ref={triggerRef} onClick={() => setOpen("log")}>
				{text("log.title")}
			</Button>
			{open === undefined ? null : (
				<MediaActivityLogOverlay
					open={open}
					onChange={setOpen}
					logger={props.logger}
					triggerRef={triggerRef}
					entityId={props.entityId}
				/>
			)}
		</>
	);
}
