import type { ContractSuccess } from "@ryot-io/contract/client";
import type { ReviewContentReportBody } from "@ryot-io/contract/modules/content-reports/schemas";
import type { ImpersonationAuthorization } from "@ryot-io/contract/oauth";
import { UserId } from "@ryot-io/contract/schema/brands";
import { contentReportsRecipe } from "@ryot-io/ryotql-recipes/content-reports";
import {
	type InstanceAdminUsersPage,
	instanceAdminUsersRecipe,
	type MigrationReportPage,
	migrationReportRecipe,
	userLifecycleOperationRecipe,
} from "@ryot-io/ryotql-recipes/instance-admin";
import { Context, Effect, Layer, Schema } from "effect";

import { AdminApi } from "#/api/admin";
import { downloadAdminLogs, queryAdmin } from "#/api/instance-admin";
import { InstanceAdminSessionService } from "#/modules/instance-admin/session";
import {
	type InstanceAdminUserResetResult,
	runUserLifecycleOperation,
} from "#/modules/instance-admin/user-lifecycle";

export type InstanceAdminUsers = InstanceAdminUsersPage;
export type InstanceAdminMigrationReport = MigrationReportPage;
export type InstanceAdminUser = InstanceAdminUsers["items"][number];
export type InstanceAdminLogs = ContractSuccess<"serverLogs", "list">;
export type InstanceAdminInvitation = ContractSuccess<"instanceAdmin", "createInvitation">;
export type InstanceAdminSetDisabledResult = ContractSuccess<"instanceAdmin", "setUserDisabled">;

export type InstanceAdminPasswordResetResult = ContractSuccess<
	"instanceAdmin",
	"resetUserPassword"
>;

class InstanceAdminResetResultMissing extends Schema.TaggedError<
	InstanceAdminResetResultMissing,
	{ readonly brand: unique symbol }
>()("InstanceAdminResetResultMissing", { operationId: Schema.String }) {}

export class InstanceAdminSessionNotFound extends Schema.TaggedError<
	InstanceAdminSessionNotFound,
	{ readonly brand: unique symbol }
>()("InstanceAdminSessionNotFound", { sessionId: Schema.String }) {}

export class InstanceAdminService extends Context.Service<InstanceAdminService>()(
	"@ryot-io/kernel-client/modules/instance-admin/service/InstanceAdminService",
	{
		make: Effect.gen(function* () {
			const api = yield* AdminApi;
			const sessions = yield* InstanceAdminSessionService;
			const credentials = Effect.fn("InstanceAdminService.credentials")(function* (
				sessionId: string,
			) {
				const session = yield* sessions.get(sessionId);
				if (session === null) {
					return yield* new InstanceAdminSessionNotFound({ sessionId });
				}
				return session;
			});
			const listLogs = Effect.fn("InstanceAdminService.listLogs")(function* (
				sessionId: string,
				after: string | undefined,
				limit: number,
			) {
				const { token, origin } = yield* credentials(sessionId);
				return yield* api.run(origin, token, (client) =>
					client.serverLogs.list({ query: { limit, after } }),
				);
			});
			const downloadLogs = Effect.fn("InstanceAdminService.downloadLogs")(function* (
				sessionId: string,
				file?: InstanceAdminLogs["files"][number],
			) {
				const { token, origin } = yield* credentials(sessionId);
				yield* downloadAdminLogs(api, origin, token, file);
			});
			const listUsers = Effect.fn("InstanceAdminService.listUsers")(function* (
				sessionId: string,
				search: string,
				after: string | undefined,
				limit: number,
			) {
				const { token, origin } = yield* credentials(sessionId);
				return yield* queryAdmin(
					api,
					origin,
					token,
					instanceAdminUsersRecipe,
					{ search },
					{ pages: { users: { limit, after } } },
				);
			});
			const getMigrationReport = Effect.fn("InstanceAdminService.getMigrationReport")(function* (
				sessionId: string,
				after?: string,
			) {
				const { token, origin } = yield* credentials(sessionId);
				return yield* queryAdmin(
					api,
					origin,
					token,
					migrationReportRecipe,
					{},
					{ pages: { entries: { after, limit: 50 } } },
				);
			});
			const listContentReports = Effect.fn("InstanceAdminService.listContentReports")(function* (
				sessionId: string,
				after?: string,
			) {
				const { token, origin } = yield* credentials(sessionId);
				return yield* queryAdmin(
					api,
					origin,
					token,
					contentReportsRecipe,
					{},
					{ pages: { reports: { after, limit: 20 } } },
				);
			});
			const reviewContentReport = Effect.fn("InstanceAdminService.reviewContentReport")(function* (
				sessionId: string,
				reportId: string,
				body: ReviewContentReportBody,
			) {
				const { token, origin } = yield* credentials(sessionId);
				return yield* api.run(origin, token, (client) =>
					client.contentReportsAdmin.review({ payload: body, params: { reportId } }),
				);
			});
			const createInvitation = Effect.fn("InstanceAdminService.createInvitation")(function* (
				sessionId: string,
			) {
				const { token, origin } = yield* credentials(sessionId);
				return yield* api.run(origin, token, (client) => client.instanceAdmin.createInvitation());
			});
			const resetUserPassword = Effect.fn("InstanceAdminService.resetUserPassword")(function* (
				sessionId: string,
				userId: string,
			) {
				const { token, origin } = yield* credentials(sessionId);
				return yield* api.run(origin, token, (client) =>
					client.instanceAdmin.resetUserPassword({ params: { userId: UserId.make(userId) } }),
				);
			});
			const setUserDisabled = Effect.fn("InstanceAdminService.setUserDisabled")(function* (
				sessionId: string,
				userId: string,
				disabled: boolean,
			) {
				const { token, origin } = yield* credentials(sessionId);
				return yield* api.run(origin, token, (client) =>
					client.instanceAdmin.setUserDisabled({
						payload: { disabled },
						params: { userId: UserId.make(userId) },
					}),
				);
			});
			const startUserImpersonation = Effect.fn("InstanceAdminService.startUserImpersonation")(
				function* (sessionId: string, userId: string, authorization: ImpersonationAuthorization) {
					const { token, origin } = yield* credentials(sessionId);
					return yield* api.run(origin, token, (client) =>
						client.instanceAdmin.startUserImpersonation({
							payload: authorization,
							params: { userId: UserId.make(userId) },
						}),
					);
				},
			);
			const lifecycle = Effect.fn("InstanceAdminService.lifecycle")(function* (
				sessionId: string,
				userId: string,
				kind: "reset" | "delete",
			) {
				const { token, origin } = yield* credentials(sessionId);
				const params = { userId: UserId.make(userId) };
				return yield* runUserLifecycleOperation({
					poll: (operationId) =>
						queryAdmin(api, origin, token, userLifecycleOperationRecipe, { id: operationId }),
					start:
						kind === "delete"
							? api.run(origin, token, (client) => client.instanceAdmin.deleteUser({ params }))
							: api.run(origin, token, (client) => client.instanceAdmin.resetUser({ params })),
				});
			});
			const deleteUser = Effect.fn("InstanceAdminService.deleteUser")(
				(sessionId: string, userId: string) => lifecycle(sessionId, userId, "delete"),
			);
			const resetUser = Effect.fn("InstanceAdminService.resetUser")(function* (
				sessionId: string,
				userId: string,
			) {
				const operation = yield* lifecycle(sessionId, userId, "reset");
				if (operation.resetResult === null) {
					return yield* new InstanceAdminResetResultMissing({ operationId: operation.id });
				}
				return operation.resetResult satisfies InstanceAdminUserResetResult;
			});

			return {
				listLogs,
				listUsers,
				resetUser,
				deleteUser,
				downloadLogs,
				setUserDisabled,
				createInvitation,
				resetUserPassword,
				getMigrationReport,
				listContentReports,
				reviewContentReport,
				startUserImpersonation,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
