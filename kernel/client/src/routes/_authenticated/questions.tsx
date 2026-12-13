import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { createFileRoute } from "@tanstack/react-router";

import { QuestionAccess } from "#/modules/questions/access";
import { QuestionsScreen } from "#/modules/questions/questions-screen";
import { libraryQuery } from "#/modules/questions/service";
import { AppScreen } from "#/modules/shell/app-screen";
import { HISTORY_HREF } from "#/modules/shell/destinations";

export const Route = createFileRoute("/_authenticated/questions")({ component: QuestionsRoute });

function QuestionsRoute() {
	const t = useT();
	const library = useRyotQuery(libraryQuery);
	const access = library.data === undefined ? undefined : <QuestionAccess library={library.data} />;
	return (
		<AppScreen
			width="readable"
			actions={access}
			barActions={access}
			backFallbackHref={HISTORY_HREF}
			title={t(kernelMessage("client.questions.title"))}
		>
			<QuestionsScreen />
		</AppScreen>
	);
}
