import type {
	PluginActivationApproval,
	PluginActivationReview,
} from "@ryot-io/contract/modules/plugins/schemas";
import { stableStringify } from "@ryot-io/ts-utils/json";

type ReviewedChanges = Pick<PluginActivationReview, "impact" | "changes">;

/** Whether activating needs a person's approval: the candidate grows authority or rewrites data. */
export const needsApproval = (review: ReviewedChanges) =>
	review.changes.length > 0 || review.impact.length > 0;

/** Whether an approval covers a review: every change was approved, every impact at a count no lower. */
export const approvalCovers = (approved: PluginActivationApproval, review: ReviewedChanges) => {
	const changes = new Set(approved.changes.map((change) => stableStringify(change)));
	const counts = new Map(
		approved.impact.map((impact) => [stableStringify({ ...impact, count: 0 }), impact.count]),
	);
	return (
		review.changes.every((change) => changes.has(stableStringify(change))) &&
		review.impact.every(
			(impact) => impact.count <= (counts.get(stableStringify({ ...impact, count: 0 })) ?? 0),
		)
	);
};
