import { Schema } from "@ryot-io/plugin-kit/effect";

export const ExerciseLibraryTaxonomyOutput = Schema.Struct({ count: Schema.Int });
export const ExerciseLibraryPageInput = Schema.Struct({ page: Schema.Int });
export const ExerciseLibraryPageOutput = Schema.Struct({ nextPage: Schema.NullOr(Schema.Int) });
