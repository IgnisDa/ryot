import { writeState, type WriteTransaction } from "#platform/db/write-transaction";

import { type RelationshipIdentityInput, relationshipMutationLockKey } from "./repository";

/** The relationships a transaction's change set writes itself, by lock key. */
const explicitRelationships = writeState((_: WriteTransaction) => new Set<string>());

/** Records relationships the change set writes, so lifecycle work leaves them to that write. */
export const declareExplicitRelationships = (
	transaction: WriteTransaction,
	identities: Iterable<RelationshipIdentityInput>,
) => {
	const declared = explicitRelationships(transaction);
	for (const identity of identities) {
		declared.add(relationshipMutationLockKey(identity));
	}
};

export const isExplicitRelationship = (
	transaction: WriteTransaction,
	identity: RelationshipIdentityInput,
) => explicitRelationships(transaction).has(relationshipMutationLockKey(identity));
