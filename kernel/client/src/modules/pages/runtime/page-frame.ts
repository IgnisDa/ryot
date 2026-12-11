import type { PageFrameConstraint } from "@ryot-io/contract/modules/pages/identity";
import type { PreparedClientPage } from "@ryot-io/contract/modules/pages/schemas";

export const pageFrameConstraint = ({
	target,
	renderer,
}: Pick<PreparedClientPage["context"], "target" | "renderer">): undefined | PageFrameConstraint => {
	if (target.kind === "plugin-draft") {
		return { kind: "read-only" };
	}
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
