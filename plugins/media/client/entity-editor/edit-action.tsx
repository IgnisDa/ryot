import type { Text } from "@ryot-io/plugin-client-sdk/react";
import { useRyot } from "@ryot-io/plugin-client-sdk/react";
import { Button, type MenuItem } from "@ryot-io/plugin-ui-sdk";

import {
	mediaChildCreateSearch,
	type MediaChildEntitySchemaSlug,
	mediaEntityCreateRoute,
	mediaEntityEditors,
	mediaEntityEditRoute,
} from "../../shared/media-entity-editors";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { useMediaMessages } from "../messages";

export function MediaChildEditAction(props: {
	readonly label: Text;
	readonly entityId: string;
	readonly childSchemaSlug: MediaChildEntitySchemaSlug;
}) {
	return (
		<MediaEditorRouteButton
			label={props.label}
			path={mediaEntityEditRoute(props.childSchemaSlug, props.entityId)}
		/>
	);
}

export function MediaChildCreateAction(props: {
	readonly label: Text;
	readonly parentEntityId: string;
	readonly childSchemaSlug: MediaChildEntitySchemaSlug;
	readonly initialProperties: Readonly<Record<string, number>>;
}) {
	return (
		<MediaEditorRouteButton
			label={props.label}
			path={mediaEntityCreateRoute(props.childSchemaSlug)}
			search={mediaChildCreateSearch(props.parentEntityId, props.initialProperties)}
		/>
	);
}

/** The menu item that edits an entry its owner created; entries from a provider have none. */
export function useMediaEditItem(props: {
	readonly label?: Text;
	readonly entityId: string;
	readonly isCustom: boolean;
	readonly entitySchemaSlug: string;
}): MenuItem | undefined {
	const text = useMediaMessages();
	const open = useMediaEditorRoute();
	return props.isCustom && Object.hasOwn(mediaEntityEditors, props.entitySchemaSlug)
		? {
				key: "edit",
				label: props.label ?? text("record.edit"),
				onSelect: () => open(mediaEntityEditRoute(props.entitySchemaSlug, props.entityId)),
			}
		: undefined;
}

const useMediaEditorRoute = () => {
	const client = useRyot();
	return (path: string, search: Readonly<Record<string, string>> = {}) =>
		client.navigation.push({ path, search, kind: "plugin-route", packageId: PLUGIN_PACKAGE_ID });
};

function MediaEditorRouteButton(props: {
	readonly label: Text;
	readonly path: string;
	readonly search?: Readonly<Record<string, string>>;
}) {
	const open = useMediaEditorRoute();
	return (
		<Button variant="secondary" onClick={() => open(props.path, props.search)}>
			{props.label}
		</Button>
	);
}
