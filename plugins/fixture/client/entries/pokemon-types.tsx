import { useFormatters, useMessages } from "@ryot-io/plugin-client-sdk/react";

import { catalogMessage } from "../../shared/messages.generated";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";

type PokemonTypesProps = { readonly name: string; readonly types: readonly string[] };

const PokemonTypes = ({ name, types }: PokemonTypesProps) => {
	const text = useMessages(PLUGIN_PACKAGE_ID, catalogMessage);
	const formatters = useFormatters();
	return (
		<p className="text-label text-text-muted" aria-label={text("pokemon-types.title", { name })}>
			{types.length === 0
				? text("common.status.unavailable")
				: formatters.list({ type: "conjunction" }).format(types)}
		</p>
	);
};

export default PokemonTypes;
