import { Context, Effect, Layer, Path } from "effect";

export const posixPath = Context.get(
	Effect.runSync(Effect.scoped(Layer.build(Path.layer))),
	Path.Path,
);
