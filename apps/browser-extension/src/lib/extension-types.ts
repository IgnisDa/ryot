import type { Message } from "@ryot-io/i18n/message";

export enum ExtensionStatus {
	Idle = "idle",
	LookupFailed = "lookup_failed",
	VideoDetected = "video_detected",
	TrackingActive = "tracking_active",
	LookupInProgress = "lookup_in_progress",
}

export interface FormState {
	error?: Message;
	status: "idle" | "submitted" | "submitting";
}
