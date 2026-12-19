import { useNavigate } from "@tanstack/react-router";

import { useCollectionReviewScreen } from "#/modules/collections/review-screen";
import { useCollectionScreens } from "#/modules/collections/screens";
import { useReportEntityScreen } from "#/modules/content-reports/screens";
import { type ClientPageDocument, useClientPageDocument } from "#/modules/pages/documents/state";
import { EntityPickerModal } from "#/modules/provider-add/modal";
import { useEntityPickerSession } from "#/modules/provider-add/picker-session";
import { useShareScreen } from "#/modules/publishing/share";
import { useReminderScreen } from "#/modules/reminders/screens";

export function ClientPage(props: Pick<ClientPageDocument, "title" | "prepared">) {
	const navigate = useNavigate();
	const { open, session } = useEntityPickerSession();
	const collections = useCollectionScreens();
	const reminders = useReminderScreen();
	const reports = useReportEntityScreen();
	const reviews = useCollectionReviewScreen();
	const sharing = useShareScreen();
	useClientPageDocument({
		...props,
		onPickEntity: open,
		onShare: sharing.onShare,
		onReportEntity: reports.onReportEntity,
		onManageReminders: reminders.onManageReminders,
		onEditCollection: collections.onEditCollection,
		onAddToCollection: collections.onAddToCollection,
		onManageCollectionReviews: reviews.onManageCollectionReviews,
		onChangeCollectionMembers: collections.onChangeCollectionMembers,
		inert:
			session !== null ||
			collections.open ||
			reviews.open ||
			reminders.open ||
			reports.open ||
			sharing.open,
	});
	return (
		<>
			{session === null ? null : (
				<EntityPickerModal
					onComplete={session.complete}
					schema={session.request.schema}
					library={session.request.library}
					initialQuery={session.request.initialQuery}
					onCreate={(href) => void navigate({ href })}
					onClose={() => session.complete({ kind: "cancelled" })}
				/>
			)}
			{collections.screen}
			{reviews.screen}
			{reminders.screen}
			{reports.screen}
			{sharing.screen}
		</>
	);
}
