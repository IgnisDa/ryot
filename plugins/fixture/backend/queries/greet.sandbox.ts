import { defineQuery } from "@ryot-io/plugin-backend-sdk/query";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { greetQuery } from "../../shared/greet";

export default defineQuery({
	slug: "greet",
	title: "Greet",
	contract: greetQuery,
	name: "Fixture greeting",
	run: (input) => Effect.succeed({ greetings: [{ greeting: `Hello, ${input.name}` }] }),
	description: "A greeting for the supplied nonempty name, without reading stored data.",
});
