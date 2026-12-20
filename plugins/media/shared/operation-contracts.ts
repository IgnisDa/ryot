import { defineOperationContract } from "@ryot-io/plugin-kit/operations";

import { MetadataLookupInput, MetadataLookupOutput } from "./integration-operations";
import {
	MediaActivityDeleteInput,
	MediaActivityEditOutput,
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
import { MediaUserDataInput, MediaUserDataOutput } from "./media-user-data-operations";
import { PLUGIN_PACKAGE_ID } from "./plugin-identity";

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

export const metadataLookupContract = defineOperationContract({
	input: MetadataLookupInput,
	packageId: PLUGIN_PACKAGE_ID,
	output: MetadataLookupOutput,
	operationSlug: "metadata-lookup",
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

export const mediaUserDataContract = defineOperationContract({
	input: MediaUserDataInput,
	output: MediaUserDataOutput,
	packageId: PLUGIN_PACKAGE_ID,
	operationSlug: "media-user-data",
});
