import type { UserId } from "@ryot-io/contract/schema/brands";

import type { SidecarTier } from "../protocol/messages";

// System-trust processes are shared; a user-trust process serves only its owner's runs.
export const sandboxInstanceKey = (tier: typeof SidecarTier.Type, owner: null | UserId) =>
	owner === null ? `system/${tier}` : `user/${owner}/${tier}`;

export const residentInstance = sandboxInstanceKey("core", null);

export const isResidentInstance = (instance: string) => instance === residentInstance;
