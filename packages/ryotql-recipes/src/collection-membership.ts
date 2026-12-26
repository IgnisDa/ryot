import { COLLECTION_MEMBERSHIP_SLUG } from "@ryot-io/contract/modules/collections/membership";
import type { ScalarExpression, TableReference } from "@ryot-io/contract/modules/ryotql/authored";
import { and, column, eq, relationshipSchemaPredicate } from "@ryot-io/ryotql";

export const collectionMembershipPredicate = (
	membership: TableReference,
	input: { readonly member?: ScalarExpression; readonly collection?: ScalarExpression } = {},
) =>
	and(
		relationshipSchemaPredicate(membership, COLLECTION_MEMBERSHIP_SLUG, { kind: "kernel" }),
		...(input.member === undefined ? [] : [eq(column(membership, "sourceEntityId"), input.member)]),
		...(input.collection === undefined
			? []
			: [eq(column(membership, "targetEntityId"), input.collection)]),
	);
