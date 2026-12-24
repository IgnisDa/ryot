import type { RyotQueryResult } from "@ryot-io/plugin-client-sdk/react";

import { mediaAspectOf } from "../../shared/schema-aspects";
import { useMediaMessages } from "../messages";
import { libraryEntries, type LibraryStateData } from "./continue-rail";
import { HomeRail } from "./home-rail";

export function BacklogRail(props: {
	readonly compact: boolean;
	readonly result: RyotQueryResult<LibraryStateData>;
}) {
	const text = useMediaMessages();
	return (
		<HomeRail
			result={props.result}
			compact={props.compact}
			title={text("home.backlog.title")}
			tiles={(data) =>
				libraryEntries(data).map(({ item }) => ({
					item,
					key: item.id,
					markable: item,
					aspect: mediaAspectOf(item.schemaSlug),
				}))
			}
		/>
	);
}
