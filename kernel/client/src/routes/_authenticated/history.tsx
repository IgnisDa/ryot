import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { buttonClassName, ScreenBarButton } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { HistoryScreen } from "#/modules/history/history-screen";
import { activateLink } from "#/modules/navigation/link-activation";
import { AppScreen } from "#/modules/shell/app-screen";
import { CALENDAR_HREF, QUESTIONS_HREF } from "#/modules/shell/destinations";

export const Route = createFileRoute("/_authenticated/history")({
	component: HistoryRoute,
	validateSearch: (search): { readonly key?: string } =>
		typeof search.key === "string" && search.key !== "" ? { key: search.key } : {},
});

function HistoryRoute() {
	const t = useT();
	const navigate = useNavigate();
	const { key } = Route.useSearch();
	const calendar = t(kernelMessage("client.history.calendar"));
	const questions = t(kernelMessage("client.questions.title"));
	const openCalendar = () => void navigate({ href: CALENDAR_HREF });
	const openQuestions = () => void navigate({ href: QUESTIONS_HREF });
	return (
		<AppScreen
			width="readable"
			title={t(kernelMessage("client.history.title"))}
			barActions={
				<>
					<ScreenBarButton label={questions} onClick={openQuestions}>
						<AppIcon size="lg" name="chart-column" />
					</ScreenBarButton>
					<ScreenBarButton label={calendar} onClick={openCalendar}>
						<AppIcon size="lg" name="calendar" />
					</ScreenBarButton>
				</>
			}
			actions={
				<>
					<a
						href={QUESTIONS_HREF}
						onClick={activateLink(openQuestions)}
						className={buttonClassName("secondary", "md")}
					>
						<AppIcon name="chart-column" />
						{questions}
					</a>
					<a
						href={CALENDAR_HREF}
						onClick={activateLink(openCalendar)}
						className={buttonClassName("secondary", "md")}
					>
						<AppIcon name="calendar" />
						{calendar}
					</a>
				</>
			}
		>
			<HistoryScreen entryKey={key} key={key ?? ""} />
		</AppScreen>
	);
}
