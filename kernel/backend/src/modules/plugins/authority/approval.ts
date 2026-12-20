import type {
	PluginActivationApproval,
	PluginActivationReview,
} from "@ryot-io/contract/modules/plugins/schemas";
import { stableStringify } from "@ryot-io/ts-utils/json";

type ReviewedChanges = Pick<PluginActivationReview, "changes">;

export const needsApproval = (review: ReviewedChanges) => review.changes.length > 0;

export const approvalCovers = (approved: PluginActivationApproval, review: ReviewedChanges) => {
	const changes = new Set(approved.changes.map((change) => stableStringify(change)));
	return review.changes.every((change) => changes.has(stableStringify(change)));
};
