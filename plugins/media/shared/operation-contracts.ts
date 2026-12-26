import { defineOperationContract } from "@ryot-io/plugin-kit/operations";

import {
	MEDIA_ACTIVITY_FOLLOW_UP_SLUG,
	MediaActivityDeleteInput,
	MediaActivityEditOutput,
	MediaActivityFollowUpInput,
	MediaActivityFollowUpOutput,
	MediaActivityLogInput,
	MediaActivityLogOutput,
	MediaActivityUpdateInput,
} from "./media-activity-operations";
import {
	MediaMonitoringDisableInput,
	MediaMonitoringEnableInput,
	MediaMonitoringOutput,
} from "./media-monitoring-operations";
import { MediaCopyWriteInput, MediaCopyWriteOutput } from "./media-ownership-operations";
import {
	MediaReviewCreateInput,
	MediaReviewDeleteInput,
	MediaReviewOutput,
	MediaReviewUpdateInput,
} from "./media-review-operations";
import { MediaTitlesBulkInput, MediaTitlesBulkOutput } from "./media-titles-bulk-operations";
import { MediaUserDataInput, MediaUserDataOutput } from "./media-user-data-operations";
import { PLUGIN_PACKAGE_ID } from "./plugin-identity";
import { ShortVideosSetInput, ShortVideosSetOutput } from "./short-videos";

export const mediaCopyWriteContract = defineOperationContract({
	input: MediaCopyWriteInput,
	packageId: PLUGIN_PACKAGE_ID,
	output: MediaCopyWriteOutput,
	operationSlug: "media-copy-write",
});

export const mediaMonitoringEnableContract = defineOperationContract({
	packageId: PLUGIN_PACKAGE_ID,
	output: MediaMonitoringOutput,
	input: MediaMonitoringEnableInput,
	operationSlug: "media-monitoring-enable",
});

export const mediaMonitoringDisableContract = defineOperationContract({
	packageId: PLUGIN_PACKAGE_ID,
	output: MediaMonitoringOutput,
	input: MediaMonitoringDisableInput,
	operationSlug: "media-monitoring-disable",
});

export const mediaReviewCreateContract = defineOperationContract({
	output: MediaReviewOutput,
	packageId: PLUGIN_PACKAGE_ID,
	input: MediaReviewCreateInput,
	operationSlug: "media-review-create",
});

export const mediaReviewUpdateContract = defineOperationContract({
	output: MediaReviewOutput,
	packageId: PLUGIN_PACKAGE_ID,
	input: MediaReviewUpdateInput,
	operationSlug: "media-review-update",
});

export const mediaReviewDeleteContract = defineOperationContract({
	output: MediaReviewOutput,
	packageId: PLUGIN_PACKAGE_ID,
	input: MediaReviewDeleteInput,
	operationSlug: "media-review-delete",
});

export const mediaActivityLogContract = defineOperationContract({
	packageId: PLUGIN_PACKAGE_ID,
	input: MediaActivityLogInput,
	output: MediaActivityLogOutput,
	operationSlug: "media-activity-log",
});

export const mediaActivityUpdateContract = defineOperationContract({
	packageId: PLUGIN_PACKAGE_ID,
	output: MediaActivityEditOutput,
	input: MediaActivityUpdateInput,
	operationSlug: "media-activity-update",
});

export const mediaActivityDeleteContract = defineOperationContract({
	packageId: PLUGIN_PACKAGE_ID,
	output: MediaActivityEditOutput,
	input: MediaActivityDeleteInput,
	operationSlug: "media-activity-delete",
});

export const mediaActivityFollowUpContract = defineOperationContract({
	packageId: PLUGIN_PACKAGE_ID,
	input: MediaActivityFollowUpInput,
	output: MediaActivityFollowUpOutput,
	operationSlug: MEDIA_ACTIVITY_FOLLOW_UP_SLUG,
});

export const mediaUserDataContract = defineOperationContract({
	input: MediaUserDataInput,
	output: MediaUserDataOutput,
	packageId: PLUGIN_PACKAGE_ID,
	operationSlug: "media-user-data",
});

export const mediaTitlesBulkContract = defineOperationContract({
	input: MediaTitlesBulkInput,
	packageId: PLUGIN_PACKAGE_ID,
	output: MediaTitlesBulkOutput,
	operationSlug: "media-titles-bulk",
});

export const shortVideosSetContract = defineOperationContract({
	input: ShortVideosSetInput,
	packageId: PLUGIN_PACKAGE_ID,
	output: ShortVideosSetOutput,
	operationSlug: "short-videos-set",
});
