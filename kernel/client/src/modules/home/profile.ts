import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";

import { readAppId } from "#/api/application-id";
import { directoryQuery } from "#/modules/applications/profiles";

/** The app Home belongs to: what it opens on, and whether it only shows things. */
export const useHomeProfile = (readOnly: boolean) => {
	const directory = useRyotQuery(directoryQuery);
	const id = readAppId();
	const profile = directory.data?.apps.find((app) => (id === null ? app.isDefault : app.id === id));
	return {
		id: profile?.id,
		start: profile?.start,
		isPending: directory.isPending,
		readOnly: readOnly || profile?.readOnly === true,
		isPersonal: profile === undefined || profile.isDefault,
	};
};
