import { Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperationContract } from "@ryot-io/plugin-kit/operations";
import { IsoTimestamp } from "@ryot-io/plugin-kit/schema";

import { PLUGIN_PACKAGE_ID } from "./plugin-identity";

const LogItemInput = Schema.Struct({ loggedAt: IsoTimestamp, itemId: Schema.NonEmptyString });

const LogItemOutput = Schema.Struct({ itemId: Schema.String });

export const logItemContract = defineOperationContract({
	input: LogItemInput,
	output: LogItemOutput,
	operationSlug: "log-item",
	packageId: PLUGIN_PACKAGE_ID,
});
