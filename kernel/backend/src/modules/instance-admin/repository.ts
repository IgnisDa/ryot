import type { UserId } from "@ryot-io/contract/schema/brands";
import { and, eq, inArray, isNotNull, notExists, sql, type SQLWrapper } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import * as schema from "#schema/tables/auth";
import { userLifecycleOperation } from "#schema/tables/user-lifecycle";

const completedDeletionFor = (userId: string | SQLWrapper) =>
	and(
		eq(userLifecycleOperation.userId, userId),
		eq(userLifecycleOperation.kind, "delete"),
		eq(userLifecycleOperation.status, "completed"),
	);

export class InstanceAdminRepository extends Context.Service<InstanceAdminRepository>()(
	"@ryot-io/kernel-backend/modules/instance-admin/repository/InstanceAdminRepository",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const lockProvisioning = session.run((db) =>
				db.execute(
					sql`select pg_advisory_xact_lock(hashtextextended('ryot:user-provisioning', 0))`,
				),
			);

			const findProvisioningReceipt = Effect.fn("InstanceAdminRepository.findProvisioningReceipt")(
				function* (requestId: string) {
					const [receipt] = yield* session.run((db) =>
						db
							.select()
							.from(schema.userProvisioningReceipt)
							.where(eq(schema.userProvisioningReceipt.requestId, requestId)),
					);
					return receipt;
				},
			);

			const hasProvisionedOwner = Effect.fn("InstanceAdminRepository.hasProvisionedOwner")(
				function* (ownerId: string) {
					const receipt = schema.userProvisioningReceipt;
					const operation = userLifecycleOperation;
					const [unretired] = yield* session.run((db) =>
						db
							.select({ requestId: receipt.requestId })
							.from(receipt)
							.where(
								and(
									eq(receipt.ownerId, ownerId),
									isNotNull(receipt.userId),
									notExists(
										db
											.select({ id: operation.id })
											.from(operation)
											.where(completedDeletionFor(receipt.userId)),
									),
								),
							)
							.limit(1),
					);
					return unretired !== undefined;
				},
			);

			const recordProvisioning = (receipt: typeof schema.userProvisioningReceipt.$inferInsert) =>
				session.run((db) => db.insert(schema.userProvisioningReceipt).values(receipt));

			const hasCompletedDeletion = Effect.fn("InstanceAdminRepository.hasCompletedDeletion")(
				function* (userId: UserId) {
					const [row] = yield* session.run((db) =>
						db
							.select({ id: userLifecycleOperation.id })
							.from(userLifecycleOperation)
							.where(completedDeletionFor(userId))
							.limit(1),
					);
					return row !== undefined;
				},
			);

			const findProvisionedUser = Effect.fn("InstanceAdminRepository.findProvisionedUser")(
				function* (userId: string) {
					const [row] = yield* session.run((db) =>
						db
							.select({ retiringAt: schema.user.retiringAt })
							.from(schema.user)
							.where(eq(schema.user.id, userId))
							.for("share"),
					);
					return row;
				},
			);

			const listAccountsForUsers = Effect.fn("InstanceAdminRepository.listAccountsForUsers")(
				function* (userIds: string[]) {
					return yield* session.run((db) =>
						db
							.select({ userId: schema.account.userId, providerId: schema.account.providerId })
							.from(schema.account)
							.where(inArray(schema.account.userId, userIds)),
					);
				},
			);

			const findUserById = Effect.fn("InstanceAdminRepository.findUserById")(function* (
				userId: UserId,
			) {
				const [row] = yield* session.run((db) =>
					db
						.select({ id: schema.user.id, email: schema.user.email })
						.from(schema.user)
						.where(eq(schema.user.id, userId))
						.limit(1),
				);
				return row ?? null;
			});

			const findUserDisabledState = Effect.fn("InstanceAdminRepository.findUserDisabledState")(
				function* (userId: UserId) {
					const [row] = yield* session.run((db) =>
						db
							.select({ disabledAt: schema.user.disabledAt, retiringAt: schema.user.retiringAt })
							.from(schema.user)
							.where(eq(schema.user.id, userId))
							.limit(1)
							.for("update"),
					);
					return row ?? null;
				},
			);

			return {
				findUserById,
				lockProvisioning,
				recordProvisioning,
				hasProvisionedOwner,
				findProvisionedUser,
				hasCompletedDeletion,
				listAccountsForUsers,
				findUserDisabledState,
				findProvisioningReceipt,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
