import { UserId } from "@ryot-io/contract/schema/brands";
import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";

import { shareActionWith } from "#/modules/device/share";
import { useInstanceAdmin } from "#/modules/instance-admin/context";
import { InstanceAdminImpersonationService } from "#/modules/instance-admin/impersonation";
import { InstanceAdminService } from "#/modules/instance-admin/service";
import { UsersAdministration } from "#/modules/instance-admin/users-administration";

export const Route = createFileRoute("/instance-admin/users")({ component: InstanceAdminUsers });

function InstanceAdminUsers() {
	const { server, runtime } = Route.useRouteContext();
	const { sessionId, unauthorized } = useInstanceAdmin();
	const service = runtime.runSync(InstanceAdminService);
	const impersonation = runtime.runSync(InstanceAdminImpersonationService);
	const operations = {
		createInvitation: () => service.createInvitation(sessionId),
		resetUser: (userId: string) => service.resetUser(sessionId, userId),
		deleteUser: (userId: string) => service.deleteUser(sessionId, userId),
		resetUserPassword: (userId: string) => service.resetUserPassword(sessionId, userId),
		setUserDisabled: (userId: string, disabled: boolean) =>
			service.setUserDisabled(sessionId, userId, disabled),
		listUsers: (search: string, after: string | undefined, limit: number) =>
			service.listUsers(sessionId, search, after, limit),
		impersonateUser: (userId: string) =>
			impersonation
				.start(sessionId, UserId.make(userId), server)
				.pipe(
					Effect.flatMap(({ url, native }) =>
						native
							? Effect.succeed(url)
							: Effect.sync(() => window.location.assign(url)).pipe(Effect.as(null)),
					),
				),
	};

	return (
		<UsersAdministration
			operations={operations}
			onUnauthorized={unauthorized}
			shareAction={shareActionWith((work, onExit) => runtime.runCallback(work, { onExit }))}
		/>
	);
}
