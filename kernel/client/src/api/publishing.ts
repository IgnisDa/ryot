import type { ContractPayload } from "@ryot-io/contract/client";
import { Effect } from "effect";
import { HttpClient } from "effect/http";

import { browserServerOrigin } from "./origin";
import { readSharedRows, visitPage } from "./public";

export const readVisitorRows = (input: ContractPayload<"visitors", "rows">) =>
	Effect.gen(function* () {
		const origin = yield* browserServerOrigin;
		return yield* readSharedRows(yield* HttpClient.HttpClient, origin, input);
	});

export const openVisitorPage = (
	input: ContractPayload<"visitors", "exchange"> | ContractPayload<"visitors", "publicPage">,
	initial?: string,
) =>
	Effect.gen(function* () {
		const origin = yield* browserServerOrigin;
		return yield* visitPage(yield* HttpClient.HttpClient, origin, input, initial);
	});
