import type { PageFrameConstraint } from "@ryot-io/contract/modules/pages/identity";
import type { PreparedClientPage } from "@ryot-io/contract/modules/pages/schemas";

export const pageFrameConstraint = (
	renderer: PreparedClientPage["context"]["renderer"],
): undefined | PageFrameConstraint => {
	if (renderer.kind !== "page") {
		return undefined;
	}
	return renderer.stage === "draft"
		? { kind: "read-only" }
		: {
				kind: "published",
				authority: {
					pageId: renderer.pageId,
					revision: renderer.revision,
					definitionHash: renderer.definitionHash,
					authorityRevision: renderer.authorityRevision,
				},
			};
};
