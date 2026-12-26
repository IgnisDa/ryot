import { Schema } from "@ryot-io/plugin-kit/effect";

export const FitnessSettingsInput = Schema.Struct({ artifactHandle: Schema.NonEmptyString });
export const FitnessSettingsOutput = Schema.Struct({ timezone: Schema.String });
