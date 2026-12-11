import {
	PluginConflictError,
	PluginFirstPartyAppRequired,
	PluginRequestError,
} from "@ryot-io/contract/modules/plugins/schemas";
import {
	type PluginPackageId,
	PluginPackageSegment,
	pluginPackageSegments,
	type UserId,
} from "@ryot-io/contract/schema/brands";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { slugify } from "@ryot-io/ts-utils/slug";
import { Context, Effect, Layer, Schema } from "effect";

import { AuthRepository } from "#modules/accounts/auth/repository";
import { DatabaseSession } from "#platform/db/session";

import { PluginRepository } from "../packages/repository";
import { reservedPluginPublishers } from "../packages/validation";

const PUBLISHER_MAX_LENGTH = 64;
const isPublisher = Schema.is(PluginPackageSegment);

const publisherReserved = () => new PluginRequestError({ reason: { code: "publisher-reserved" } });

/** The publishers no user may author under: the reserved names and those of system plugins. */
export const reservedPluginPublisherSet = Effect.fn("reservedPluginPublisherSet")(function* (
	repository: PluginRepository["Service"],
) {
	return new Set([...reservedPluginPublishers, ...(yield* repository.listSystemPublishers())]);
});

/**
 * The publisher of the package IDs a user authors. It is chosen once: `claim` defaults it to the
 * account name, a user's first push adopts the pushed one, and `set` changes it while the user has
 * no active or pending private plugins under it. Each runs under the user's plugin ingestion lock.
 */
export class PluginPublishers extends Context.Service<PluginPublishers>()(
	"@ryot-io/kernel-backend/modules/plugins/publishers/service/PluginPublishers",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const auth = yield* AuthRepository;
			const repository = yield* PluginRepository;

			const reserved = () => reservedPluginPublisherSet(repository);

			/**
			 * The user's publisher, set to the slug of their account name if they had none. A publisher
			 * that is reserved since it was set is refused.
			 */
			const claim = Effect.fn("PluginPublishers.claim")(function* (userId: UserId) {
				yield* repository.lockIngestionForUser(userId);
				const account = yield* auth.findPluginPublisher(userId);
				if (account.publisher !== null) {
					return (yield* reserved()).has(account.publisher)
						? yield* publisherReserved()
						: account.publisher;
				}
				const slug = slugify(account.name.normalize("NFKD"))
					.slice(0, PUBLISHER_MAX_LENGTH)
					.replace(/-+$/, "");
				const publisher =
					isPublisher(slug) && !(yield* reserved()).has(slug)
						? slug
						: `user-${sha256Hex(userId).slice(0, 8)}`;
				yield* auth.setPluginPublisher(userId, publisher);
				return publisher;
			});

			/** Refuses a pushed package ID of another publisher; a user without one adopts it. */
			const adopt = Effect.fn("PluginPublishers.adopt")(function* (
				userId: UserId,
				packageId: PluginPackageId,
			) {
				yield* repository.lockIngestionForUser(userId);
				const { publisher } = pluginPackageSegments(packageId);
				const account = yield* auth.findPluginPublisher(userId);
				if (account.publisher === publisher) {
					return yield* Effect.void;
				}
				if (account.publisher !== null) {
					return yield* new PluginConflictError({
						reason: { code: "publisher-mismatch", publisher: account.publisher },
					});
				}
				if ((yield* reserved()).has(publisher)) {
					return yield* publisherReserved();
				}
				return yield* auth.setPluginPublisher(userId, publisher);
			});

			const set = Effect.fn("PluginPublishers.set")(function* (input: {
				readonly userId: UserId;
				readonly publisher: string;
				readonly firstParty: boolean;
			}) {
				if (!input.firstParty) {
					return yield* new PluginFirstPartyAppRequired({
						reason: { code: "first-party-app-required" },
					});
				}
				if ((yield* reserved()).has(input.publisher)) {
					return yield* publisherReserved();
				}
				return yield* database.transaction(
					Effect.gen(function* () {
						yield* repository.lockIngestionForUser(input.userId);
						const account = yield* auth.findPluginPublisher(input.userId);
						if (account.publisher === input.publisher) {
							return yield* Effect.void;
						}
						if (
							account.publisher !== null &&
							(yield* repository.hasPrivatePlugins(input.userId, account.publisher))
						) {
							return yield* new PluginConflictError({ reason: { code: "publisher-locked" } });
						}
						return yield* auth.setPluginPublisher(input.userId, input.publisher);
					}),
				);
			});

			return { set, adopt, claim };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
