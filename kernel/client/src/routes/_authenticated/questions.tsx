import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { buttonClassName, ScreenBarButton } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { activateLink } from "#/modules/navigation/link-activation";
import { QuestionAccess } from "#/modules/questions/access";
import { QuestionsScreen } from "#/modules/questions/questions-screen";
import { libraryQuery } from "#/modules/questions/service";
import { RULES_HREF } from "#/modules/rules/service";
import { AppScreen } from "#/modules/shell/app-screen";
import { HISTORY_HREF } from "#/modules/shell/destinations";

export const Route = createFileRoute("/_authenticated/questions")({ component: QuestionsRoute });

function QuestionsRoute() {
	const t = useT();
	const navigate = useNavigate();
	const library = useRyotQuery(libraryQuery);
	const rules = t(kernelMessage("client.rules.title"));
	const openRules = () => void navigate({ href: RULES_HREF });
	const access = library.data === undefined ? undefined : <QuestionAccess library={library.data} />;
	return (
		<AppScreen
			width="readable"
			backFallbackHref={HISTORY_HREF}
			title={t(kernelMessage("client.questions.title"))}
			barActions={
				<>
					<ScreenBarButton label={rules} onClick={openRules}>
						<AppIcon size="lg" name="clock" />
					</ScreenBarButton>
					{access}
				</>
			}
			actions={
				<>
					<a
						href={RULES_HREF}
						onClick={activateLink(openRules)}
						className={buttonClassName("secondary", "sm")}
					>
						<AppIcon name="clock" />
						{rules}
					</a>
					{access}
				</>
			}
		>
			<QuestionsScreen />
		</AppScreen>
	);
}
