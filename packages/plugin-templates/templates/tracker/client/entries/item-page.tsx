import { EntityEditorScreen } from "@ryot-io/plugin-client-sdk/entity-editor";
import { usePluginLocation } from "@ryot-io/plugin-client-sdk/plugin";

import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";

export default function ItemPage() {
	const location = usePluginLocation();
	if (location.kind !== "entity") {
		return null;
	}
	return (
		<EntityEditorScreen
			entitySchemaSlug="item"
			packageId={PLUGIN_PACKAGE_ID}
			mode={{ kind: "edit", entityId: location.entityId }}
		/>
	);
}
