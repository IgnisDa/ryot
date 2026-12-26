import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createFileRoute, useNavigate } from "@tanstack/react-router";

import {
	AssistantConversationList,
	useAssistantConversations,
} from "#/modules/assistant/conversation-list";
import { ASSISTANT_NAME } from "#/modules/assistant/presentation";
import { AssistantStartScreen } from "#/modules/assistant/start";
import { AuthService } from "#/modules/auth/service";
import { useIsDemoSession } from "#/modules/demo-protection";
import { AppScreen } from "#/modules/shell/app-screen";
import { useEdge } from "#/modules/shell/authenticated-shell-context";

export const Route = createFileRoute("/_authenticated/assistant/")({ component: AssistantHome });

function AssistantHome() {
	const t = useT();
	const { server, runtime } = Route.useRouteContext();
	const disabled = useIsDemoSession(runtime.runSync(AuthService).session(server));
	const edge = useEdge();
	const navigate = useNavigate();
	const { isEmpty } = useAssistantConversations();
	if (!edge.compact || isEmpty) {
		return <AssistantStartScreen disabled={disabled} />;
	}
	return (
		<AppScreen
			title={ASSISTANT_NAME}
			barActions={
				<Button size="sm" variant="ghost" onClick={() => void navigate({ to: "/assistant/new" })}>
					<AppIcon name="plus" />
					{t(kernelMessage("client.assistant.new-chat"))}
				</Button>
			}
		>
			<AssistantConversationList compact activeId={null} />
		</AppScreen>
	);
}
