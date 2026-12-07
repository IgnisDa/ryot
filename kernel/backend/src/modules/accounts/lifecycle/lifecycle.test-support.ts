import type { UserId } from "@ryot-app/contract/schema/brands";
import { Effect } from "effect";

import { UserLifecycleRepository } from "./repository";

export const userLifecycleLayer = UserLifecycleRepository.layer;

export const deleteUserData = (userId: UserId) =>
	Effect.flatMap(UserLifecycleRepository, (lifecycle) => lifecycle.deleteUserData(userId));
