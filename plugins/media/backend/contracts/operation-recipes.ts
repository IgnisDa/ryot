import { defineOperationRecipe } from "@ryot-io/plugin-kit/operations";

import { MetadataLookupInput, MetadataLookupOutput } from "../../shared/integration-operations";
import {
	MediaActivityDeleteInput,
	MediaActivityEditOutput,
	MediaActivityLogInput,
	MediaActivityLogOutput,
	MediaActivityUpdateInput,
} from "../../shared/media-activity-operations";
import {
	MediaMonitoringDisableInput,
	MediaMonitoringEnableInput,
	MediaMonitoringOutput,
} from "../../shared/media-monitoring-operations";
import { MediaCopyWriteInput, MediaCopyWriteOutput } from "../../shared/media-ownership-operations";
import {
	MediaReviewCreateInput,
	MediaReviewDeleteInput,
	MediaReviewOutput,
	MediaReviewUpdateInput,
} from "../../shared/media-review-operations";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";

const packageId = PLUGIN_PACKAGE_ID;
export const mediaCopyWriteRecipe = defineOperationRecipe({
	packageId,
	input: MediaCopyWriteInput,
	output: MediaCopyWriteOutput,
	operationSlug: "media-copy-write",
});

export const mediaMonitoringEnableRecipe = defineOperationRecipe({
	packageId,
	output: MediaMonitoringOutput,
	input: MediaMonitoringEnableInput,
	operationSlug: "media-monitoring-enable",
});

export const mediaMonitoringDisableRecipe = defineOperationRecipe({
	packageId,
	output: MediaMonitoringOutput,
	input: MediaMonitoringDisableInput,
	operationSlug: "media-monitoring-disable",
});

export const metadataLookupRecipe = defineOperationRecipe({
	packageId,
	input: MetadataLookupInput,
	output: MetadataLookupOutput,
	operationSlug: "metadata-lookup",
});

export const mediaReviewCreateRecipe = defineOperationRecipe({
	packageId,
	output: MediaReviewOutput,
	input: MediaReviewCreateInput,
	operationSlug: "media-review-create",
});

export const mediaReviewUpdateRecipe = defineOperationRecipe({
	packageId,
	output: MediaReviewOutput,
	input: MediaReviewUpdateInput,
	operationSlug: "media-review-update",
});

export const mediaReviewDeleteRecipe = defineOperationRecipe({
	packageId,
	output: MediaReviewOutput,
	input: MediaReviewDeleteInput,
	operationSlug: "media-review-delete",
});

export const mediaActivityLogRecipe = defineOperationRecipe({
	packageId,
	input: MediaActivityLogInput,
	output: MediaActivityLogOutput,
	operationSlug: "media-activity-log",
});

export const mediaActivityUpdateRecipe = defineOperationRecipe({
	packageId,
	output: MediaActivityEditOutput,
	input: MediaActivityUpdateInput,
	operationSlug: "media-activity-update",
});

export const mediaActivityDeleteRecipe = defineOperationRecipe({
	packageId,
	output: MediaActivityEditOutput,
	input: MediaActivityDeleteInput,
	operationSlug: "media-activity-delete",
});
