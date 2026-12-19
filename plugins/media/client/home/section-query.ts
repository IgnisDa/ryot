import type { RyotClient, RyotClientError } from "@ryot-io/plugin-client-sdk";
import { createRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import type { Effect } from "@ryot-io/plugin-kit/effect";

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
