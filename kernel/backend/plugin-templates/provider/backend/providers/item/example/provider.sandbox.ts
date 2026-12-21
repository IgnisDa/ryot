import { defineProvider } from "@ryot-io/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { details, search } from "./shared";

export default defineProvider({
	slug: "item.example",
	entitySchema: "item",
	operations: { search, details },
	information: { source: "example" },
	name: catalogMessage("provider.example.name"),
});
