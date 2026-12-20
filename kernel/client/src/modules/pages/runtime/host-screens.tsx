import type {
	HostScreenOutcome,
	HostScreenRequest,
	PickEntityOutcome,
	PickEntityRequest,
} from "@ryot-io/plugin-client-contract";
import { type ParsedLocation, useNavigate } from "@tanstack/react-router";
import type { Effect } from "effect";
import { Match } from "effect";

import { useCollectionReviewScreen } from "#/modules/collections/review-screen";
import { useCollectionScreens } from "#/modules/collections/screens";
import { useReportEntityScreen } from "#/modules/content-reports/screens";
import type { SavedViewDocument } from "#/modules/pages/preparation/saved-view";
import { EntityPickerModal } from "#/modules/provider-add/modal";
import { useShareScreen } from "#/modules/publishing/share";
import { useReminderScreen } from "#/modules/reminders/screens";
import { useHostScreenSession } from "#/modules/ui/host-screen-session";

import { useSavedViewPicker } from "./saved-view-picker";

export function useHostScreens(savedView: undefined | SavedViewDocument, location: ParsedLocation) {
	const navigate = useNavigate();
	const library = useSavedViewPicker(savedView, location);
	const picker = useHostScreenSession<PickEntityRequest, PickEntityOutcome>({ kind: "cancelled" });
	const collections = useCollectionScreens();
	const reminders = useReminderScreen();
	const reports = useReportEntityScreen();
	const reviews = useCollectionReviewScreen();
	const sharing = useShareScreen();
	const open = (request: HostScreenRequest): Effect.Effect<HostScreenOutcome> =>
		Match.value(request).pipe(
			Match.when({ type: "pick-entity-screen" }, savedView ? library.open : picker.open),
			Match.when({ type: "share-screen" }, sharing.onShare),
			Match.when({ type: "report-entity-screen" }, reports.onReportEntity),
			Match.when({ type: "edit-collection-screen" }, collections.onEditCollection),
			Match.when({ type: "add-to-collection-screen" }, collections.onAddToCollection),
			Match.when({ type: "manage-reminders-screen" }, reminders.onManageReminders),
			Match.when({ type: "manage-collection-reviews-screen" }, reviews.onManageCollectionReviews),
			Match.when(
				{ type: "change-collection-members-screen" },
				collections.onChangeCollectionMembers,
			),
			Match.exhaustive,
		);

	return {
		open,
		addOpen: library.addOpen,
		onPageSearch: library.rememberControls,
		inert:
			library.addOpen ||
			picker.session !== null ||
			collections.open ||
			reviews.open ||
			reminders.open ||
			reports.open ||
			sharing.open,
		screen: (
			<>
				{library.screen}
				{picker.session === null ? null : (
					<EntityPickerModal
						onComplete={picker.session.complete}
						schema={picker.session.request.schema}
						library={picker.session.request.library}
						onCreate={(href) => void navigate({ href })}
						initialQuery={picker.session.request.initialQuery}
						onClose={() => picker.session?.complete({ kind: "cancelled" })}
					/>
				)}
				{collections.screen}
				{reviews.screen}
				{reminders.screen}
				{reports.screen}
				{sharing.screen}
			</>
		),
	};
}
