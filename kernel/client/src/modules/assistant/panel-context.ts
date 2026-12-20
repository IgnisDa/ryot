import type { AssistantConversationId } from "@ryot-io/contract/schema/brands";
import { createContext, useContext } from "react";

export const AssistantPanelContext = createContext<
	undefined | ((conversationId: AssistantConversationId) => void)
>(undefined);

export const useShowAssistant = () => {
	const show = useContext(AssistantPanelContext);
	if (show === undefined) {
		throw new Error("useShowAssistant must be used inside AuthenticatedShell");
	}
	return show;
};
