import type { PreparedClientPage } from "@ryot-io/contract/modules/pages/schemas";

/** A draft preview's frame may only read; the server refuses its writes. */
export const isReadOnlyFrame = (target: PreparedClientPage["context"]["target"]) =>
	target.kind === "plugin-draft";
