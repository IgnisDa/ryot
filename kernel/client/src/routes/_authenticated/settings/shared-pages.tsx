import { EntityId } from "@ryot-io/contract/schema/brands";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createFileRoute } from "@tanstack/react-router";

import { SharedPages } from "#/modules/publishing/owner";
import { SettingsFrame } from "#/modules/settings/settings-frame";

export const Route = createFileRoute("/_authenticated/settings/shared-pages")({
	component: PagesRoute,
	validateSearch: (search: Record<string, unknown>) => ({
		...(typeof search.collection === "string"
			? { collection: EntityId.make(search.collection) }
			: {}),
		...(typeof search.item === "string" ? { item: EntityId.make(search.item) } : {}),
	}),
});
function PagesRoute() {
	const t = useT();
	const { item, collection } = Route.useSearch();
	const single = item ? { id: item, kind: "item" as const } : undefined;
	const navigate = Route.useNavigate();
	return (
		<SettingsFrame backFallbackHref="/settings" title={t(kernelMessage("client.publishing.pages"))}>
			<SharedPages
				close={() => void navigate({ search: {}, replace: true })}
				source={collection ? { id: collection, kind: "collection" } : single}
			/>
		</SettingsFrame>
	);
}
