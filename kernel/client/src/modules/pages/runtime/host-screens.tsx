import { useT } from "@ryot-io/i18n/react";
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
import { LibraryPicker } from "#/modules/library-search/library-picker";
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
	const own = picker.session?.request.own;
	const t = useT();
	const collections = useCollectionScreens();
	const reminders = useReminderScreen();
	const reports = useReportEntityScreen();
	const reviews = useCollectionReviewScreen();
	const sharing = useShareScreen();
	const open = (request: HostScreenRequest): Effect.Effect<HostScreenOutcome> =>
		Match.value(request).pipe(
			Match.when({ type: "pick-entity-screen" }, (pick) =>
				savedView && pick.own === undefined ? library.open(pick) : picker.open(pick),
			),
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
				{own === undefined ? null : (
					<LibraryPicker
						title={t(own.title)}
						excluding={own.excluding}
						schema={picker.session?.request.schema}
						onClose={() => picker.session?.complete({ kind: "cancelled" })}
						onChosen={(entityIds) => picker.session?.complete({ entityIds, kind: "selected" })}
					/>
				)}
				{picker.session === null || own !== undefined ? null : (
					<EntityPickerModal
						onComplete={picker.session.complete}
						schema={picker.session.request.schema}
						library={picker.session.request.library}
						onOpen={(href) => void navigate({ href })}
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
