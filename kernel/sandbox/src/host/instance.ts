import type { SandboxTrust } from "./authority";

export const sandboxInstanceKey = (trust: typeof SandboxTrust.Type, tier: string) =>
	`${trust}/${tier}`;

export const residentInstance = (trust: typeof SandboxTrust.Type) => `${trust}/core`;

export const isResidentInstance = (instance: string) =>
	instance === residentInstance("system") || instance === residentInstance("user");
