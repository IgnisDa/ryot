import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { executeRyotqlRecipe } from "@ryot-io/plugin-backend-sdk/core";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { entityReadRecipe } from "@ryot-io/plugin-kit/ryotql";

import { MediaSandboxError } from "./failures";

export const fetchEntity = (host: Pick<ScriptHost, "executeRyotql">, entityId: string) =>
	executeRyotqlRecipe(
		host.executeRyotql,
		entityReadRecipe,
		{ entityIds: [entityId] },
		{ pages: { entities: { after: undefined, limit: undefined } } },
	).pipe(
		Effect.flatMap(({ items }) => {
			const entity = items[0];
			return entity
				? Effect.succeed(entity)
				: Effect.fail(new MediaSandboxError({ message: "Entity not found" }));
		}),
	);
