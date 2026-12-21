import { EntityEditorScreen } from "@ryot-io/plugin-client-sdk/entity-editor";

import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";

export default function NewItem() {
	return (
		<EntityEditorScreen
			entitySchemaSlug="item"
			mode={{ kind: "create" }}
			packageId={PLUGIN_PACKAGE_ID}
		/>
	);
}
