import { PluginExecutionRequest } from "@ryot-io/contract/modules/ryotql/request";
import { Schema } from "@ryot-io/plugin-kit/effect";

import { hostResultSchema } from "../wire";

export const executeRyotqlDataSchema = Schema.Unknown;
export const executeRyotqlArgsSchema = Schema.Tuple([PluginExecutionRequest]);
export const executeRyotqlResultSchema = hostResultSchema(executeRyotqlDataSchema);
