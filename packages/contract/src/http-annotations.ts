import { Context } from "effect";
import type { HttpApiEndpoint } from "effect/http-api";

export type MutationPolicy = "read" | "write" | "demo-write";

export const MutationPolicy = Context.Reference<undefined | Exclude<MutationPolicy, "write">>(
	"@ryot-io/contract/MutationPolicy",
	{ defaultValue: () => undefined },
);

const readMethods: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

export const mutationPolicy = (
	endpoint: Pick<HttpApiEndpoint.Top, "method" | "annotations">,
): MutationPolicy =>
	Context.get(endpoint.annotations, MutationPolicy) ??
	(readMethods.has(endpoint.method) ? "read" : "write");

export const LogRouteTemplate = Context.Reference<boolean>("@ryot-io/contract/LogRouteTemplate", {
	defaultValue: () => false,
});
