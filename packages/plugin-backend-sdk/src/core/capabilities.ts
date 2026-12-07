import { SANDBOX_HOST_CAPABILITIES } from "@ryot-io/contract/modules/scripts/wire";
import { Schema } from "@ryot-io/plugin-kit/effect";

export const sandboxHostCapabilitySchema = Schema.Literals([...SANDBOX_HOST_CAPABILITIES]);
