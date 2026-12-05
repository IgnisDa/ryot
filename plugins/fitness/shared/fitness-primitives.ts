import { Schema } from "@ryot-app/plugin-kit/effect";

export const NonNegativeInt = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)));

export const NonNegativeNumber = Schema.Finite.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)));

export const Rpe = Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: 10 })));
