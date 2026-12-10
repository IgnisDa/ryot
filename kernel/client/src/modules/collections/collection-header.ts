import type { EntityId } from "@ryot-io/contract/schema/brands";
import { createRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	collectionHeaderRecipe,
	type CollectionHeaderResult,
} from "@ryot-io/ryotql-recipes/collections";

export const collectionHeaderQuery = createRyotQuery<EntityId, CollectionHeaderResult>(
	({ input, client }) => client.data.query(collectionHeaderRecipe, { collectionId: input }),
);
