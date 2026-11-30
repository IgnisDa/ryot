import { SandboxRunError } from "@ryot-app/contract/errors";
import type { JsonValue } from "@ryot-app/contract/schema/json";
import type { providerInventoryCoverageSchema } from "@ryot-app/plugin-backend-sdk/provider";
import { stableStringify } from "@ryot-app/ts-utils/json";
import { Effect } from "effect";

export const PROVIDER_INVENTORY_MAX_PAGES = 200;

export const consumeProviderInventory = Effect.fnUntraced(function* <
	Page extends { readonly coverage: typeof providerInventoryCoverageSchema.Type },
	E,
	R,
	WriteError,
	WriteContext,
>(input: {
	readonly name: string;
	readonly pageLabel: string;
	readonly firstPage: Effect.Effect<Page, E, R>;
	readonly nextPage: (continuation: JsonValue, index: number) => Effect.Effect<Page, E, R>;
	readonly write: (page: Page, index: number) => Effect.Effect<boolean, WriteError, WriteContext>;
}) {
	const seen = new Set<string>();
	let page = yield* input.firstPage;
	for (let index = 0; ; index += 1) {
		const coverage = page.coverage;
		if (coverage.status === "source-limited") {
			return yield* new SandboxRunError({
				kind: "invalid-output",
				message: `Provider inventory ${input.name} is source-limited: ${coverage.reason}`,
			});
		}
		if (!(yield* input.write(page, index))) {
			return false;
		}
		if (coverage.status === "complete") {
			return true;
		}
		if (index + 1 >= PROVIDER_INVENTORY_MAX_PAGES) {
			return yield* new SandboxRunError({
				kind: "invalid-output",
				message: `${input.pageLabel} reached the page limit`,
			});
		}
		const key = stableStringify(coverage.continuation);
		if (seen.has(key)) {
			return yield* new SandboxRunError({
				kind: "invalid-output",
				message: `${input.pageLabel} repeated a continuation without completing`,
			});
		}
		seen.add(key);
		page = yield* input.nextPage(coverage.continuation, index + 1);
	}
});
