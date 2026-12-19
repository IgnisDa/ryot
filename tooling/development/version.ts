import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";

const configured = process.env["RYOT_VERSION"]?.trim();
export const configuredVersion = configured === "" ? undefined : configured;
export const buildVersion = configuredVersion ?? WORKSPACE_VERSION;
