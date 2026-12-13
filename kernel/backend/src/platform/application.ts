import { Context } from "effect";

export const CurrentApplication = Context.Reference<string | undefined>("ryot/CurrentApplication", {
	defaultValue: () => undefined,
});
