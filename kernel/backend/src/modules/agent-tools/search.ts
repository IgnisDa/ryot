import type { DiscoveryInput } from "@ryot-io/contract/schema/agent-tool";
import type { Capability } from "@ryot-io/contract/schema/capability";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Effect } from "effect";

import { capabilitySignature } from "./declarations";
import { discover } from "./discovery";

type Namespace = { readonly namespace: string; readonly instructions?: string };

export const searchCapabilities = <Listed extends Namespace, E, R>(
	capabilities: readonly Capability[],
	namespaces: Effect.Effect<readonly Listed[], E, R>,
	input: DiscoveryInput,
) => {
	const found = discover(
		capabilities,
		(capability) => ({
			id: capability.id,
			description: capability.description,
			fields: stableStringify([capability.input, capability.output]),
		}),
		input,
	);
	if (found === null) {
		return Effect.map(namespaces, (listed) => ({ namespaces: listed }));
	}
	const detail = input.detail ?? "summary";
	const result = {
		total: found.total,
		capabilities: found.selected.map((capability) =>
			detail === "names"
				? capability.id
				: Object.assign(
						{
							id: capability.id,
							readOnly: capability.hints.readOnly,
							description: capability.description,
							destructive: capability.hints.destructive,
						},
						capability.source.kind === "declared-query"
							? {
									dependency: {
										scope: capability.source.scope,
										packageId: capability.source.packageId,
									},
								}
							: {},
						detail === "full" ? { types: capabilitySignature(capability) } : {},
					),
		),
	};
	const { namespace } = input;
	if (namespace == null) {
		return Effect.succeed(result);
	}
	return Effect.map(namespaces, (listed) => {
		const instructions = listed.find((entry) => entry.namespace === namespace)?.instructions;
		return instructions === undefined ? result : { instructions, ...result };
	});
};
