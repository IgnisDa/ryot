import { Layer } from "effect";

import { AuthUserBootstrapSchedulerLive } from "#modules/accounts/provisioning/layer";

import { LifecycleWriteGuard } from "./lifecycle-write-guard";
import { InternalOAuthProvisioningComplete } from "./oauth-provisioning";
import { AuthRepository } from "./repository";
import { AuthService } from "./service";

export const AuthServiceLive = AuthService.layer.pipe(
	Layer.provide(
		Layer.mergeAll(AuthRepository.layer, AuthUserBootstrapSchedulerLive, LifecycleWriteGuard.layer),
	),
);

export const InternalOAuthProvisioningLive = InternalOAuthProvisioningComplete.layer.pipe(
	Layer.provide(AuthRepository.layer),
);
