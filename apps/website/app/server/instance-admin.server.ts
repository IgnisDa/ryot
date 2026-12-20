import type {
	ProvisionUserBody,
	RevokeProvisioningBody,
} from "@ryot-io/instance-contract/account-admin";
import {
	type InstanceAdminClient,
	makeInstanceAdminClient,
} from "@ryot-io/instance-contract/client";
import type { UserId } from "@ryot-io/instance-contract/user";
import { Effect } from "effect";

import { getServerVariables } from "~/server/config.server";
import { WebsiteFailure } from "~/server/effect.server";

const runAdmin = <A, E>(program: (client: InstanceAdminClient) => Effect.Effect<A, E>) => {
	const serverVariables = getServerVariables();
	return makeInstanceAdminClient(
		`${serverVariables.RYOT_BASE_URL}/api`,
		serverVariables.SERVER_ADMIN_ACCESS_TOKEN,
	).pipe(
		Effect.flatMap(program),
		Effect.mapError((cause) => new WebsiteFailure({ cause })),
	);
};

export const provisionUser = (payload: ProvisionUserBody) =>
	runAdmin((client) => client.instanceAdmin.provisionUser({ payload }));

export const revokeProvisioning = (payload: RevokeProvisioningBody) =>
	runAdmin((client) => client.instanceAdmin.revokeProvisioning({ payload }));

export const resetUserPassword = (userId: UserId) =>
	runAdmin((client) => client.instanceAdmin.resetUserPassword({ params: { userId } }));

export const setUserDisabled = (userId: UserId, disabled: boolean) =>
	runAdmin((client) =>
		client.instanceAdmin.setUserDisabled({ params: { userId }, payload: { disabled } }),
	);

export const deleteUser = (userId: UserId) =>
	runAdmin((client) => client.instanceAdmin.deleteUser({ params: { userId } }));
export const deletionStatus = (operationId: string) =>
	runAdmin((client) => client.instanceAdmin.deletionStatus({ params: { operationId } }));
export const resolveDeletionTicket = (ticket: string) =>
	runAdmin((client) => client.instanceAdmin.resolveDeletionTicket({ payload: { ticket } }));
