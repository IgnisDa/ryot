import { Result, Schema } from "effect";

import { strictStruct } from "../../schema/utils";

export const PageDraftBuildIdentity = strictStruct({
	pageId: Schema.NonEmptyString,
	artifactHash: Schema.NonEmptyString,
	definitionHash: Schema.NonEmptyString,
	draftRevision: Schema.Int.check(Schema.isGreaterThan(0)),
});
export type PageDraftBuildIdentity = typeof PageDraftBuildIdentity.Type;

export const PageWriteAuthority = strictStruct({
	pageId: Schema.NonEmptyString,
	definitionHash: Schema.NonEmptyString,
	revision: Schema.Int.check(Schema.isGreaterThan(0)),
	authorityRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type PageWriteAuthority = typeof PageWriteAuthority.Type;

export const PAGE_FRAME_HEADER = "ryot-page-frame";

export const PageFrameConstraint = Schema.Union([
	strictStruct({ authority: PageWriteAuthority, kind: Schema.Literal("published") }),
	strictStruct({ kind: Schema.Literal("read-only") }),
]);
export type PageFrameConstraint = typeof PageFrameConstraint.Type;

const PageFrameHeader = Schema.fromJsonString(PageFrameConstraint);
const decodePageFrameHeader = Schema.decodeUnknownResult(PageFrameHeader);

export const encodePageFrameHeader = (constraint: PageFrameConstraint) =>
	JSON.stringify(constraint);

/** A malformed constraint leaves the request read-only. */
export const decodePageFrameConstraint = (value: string | undefined) =>
	value === undefined
		? undefined
		: Result.getOrElse(decodePageFrameHeader(value), (): PageFrameConstraint => ({
				kind: "read-only",
			}));

export class PageWriteAccessRequired extends Schema.TaggedError<
	PageWriteAccessRequired,
	{ readonly brand: unique symbol }
>()("PageWriteAccessRequired", {
	reason: Schema.Struct({ code: Schema.Literal("page-write-access-required") }),
}) {}
