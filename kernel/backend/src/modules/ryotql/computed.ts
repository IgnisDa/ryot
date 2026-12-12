import type { DemoOperationProtected } from "@ryot-io/contract/auth-middleware";
import type { AccessClass } from "@ryot-io/contract/oauth";
import { Context, type DateTime, type Effect, Schema } from "effect";

import type { ScriptSource } from "./sources";

export type ComputedQueryRun = {
	readonly scriptSlug: string;
	readonly startedAt: DateTime.Utc;
	readonly pin: ScriptSource["pin"];
	readonly arguments: Readonly<Record<string, unknown>>;
	readonly subject:
		| { readonly type: "user"; readonly userId: string; readonly accessClass: AccessClass }
		| {
				readonly userId: string;
				readonly language: null | string;
				readonly type: "publication-visitor";
				readonly plugins: ReadonlyArray<string>;
		  };
};

export class ComputedQueryUnavailable extends Schema.TaggedError<
	ComputedQueryUnavailable,
	{ readonly brand: unique symbol }
>()("ComputedQueryUnavailable", {}) {}

export class ComputedQueryFailed extends Schema.TaggedError<
	ComputedQueryFailed,
	{ readonly brand: unique symbol }
>()("ComputedQueryFailed", { logs: Schema.Array(Schema.String) }) {}

/**
 * Runs the `query` script of a computed declared query and returns its undecoded output; a run whose
 * reads a demo reader may not make fails as demo protected. Boot provides it, since scripts read
 * through RyotQL.
 */
export class ComputedQueries extends Context.Service<
	ComputedQueries,
	{
		readonly run: (
			run: ComputedQueryRun,
		) => Effect.Effect<
			unknown,
			ComputedQueryFailed | DemoOperationProtected | ComputedQueryUnavailable
		>;
	}
>()("@ryot-io/kernel-backend/modules/ryotql/computed/ComputedQueries") {}
