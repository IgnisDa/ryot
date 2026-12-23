import { Layer } from "effect";

import { AuthLive } from "#/modules/auth/layer";
import { InstanceAdminImpersonationService } from "#/modules/instance-admin/impersonation";
import { InstanceAdminService } from "#/modules/instance-admin/service";
import { InstanceAdminSessionService } from "#/modules/instance-admin/session";

const session = InstanceAdminSessionService.layer;
const service = InstanceAdminService.layer.pipe(Layer.provide(session));

export const InstanceAdminLive = Layer.mergeAll(
	service,
	session,
	InstanceAdminImpersonationService.layer.pipe(
		Layer.provideMerge(service),
		Layer.provideMerge(AuthLive),
	),
);
