import type { RyotClient, RyotClientError } from "@ryot-app/plugin-client-sdk";
import { createRyotQuery } from "@ryot-app/plugin-client-sdk/react";
import type { Effect } from "@ryot-app/plugin-kit/effect";

export const createHomeSectionQuery = <Input, Data>(
	read: (input: Input, client: RyotClient) => Effect.Effect<Data, RyotClientError>,
	visible: (data: Data) => readonly string[],
) =>
	createRyotQuery<Input, Data>(({ input, client }) => read(input, client), {
		entityWatch: ({ data }) => ({
			foreground: [],
			visible: data === undefined ? [] : visible(data),
		}),
	});
