import { Layer } from "effect";

import { InstanceAdminImpersonationService } from "#/modules/instance-admin/impersonation";
import { InstanceAdminService } from "#/modules/instance-admin/service";
import { InstanceAdminSessionService } from "#/modules/instance-admin/session";

export const InstanceAdminLive = InstanceAdminImpersonationService.layer.pipe(
	Layer.provideMerge(InstanceAdminService.layer),
	Layer.provideMerge(InstanceAdminSessionService.layer),
);
