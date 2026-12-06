import type { Message } from "@ryot-app/i18n/message";
import { useT } from "@ryot-app/i18n/react";

import { useClearClientPageDocument } from "#/modules/pages/documents/state";
import { AppScreen } from "#/modules/shell/app-screen";

export function ClientPageNotice(props: { readonly title: Message }) {
	const t = useT();
	useClearClientPageDocument();
	return <AppScreen title={t(props.title)}>{null}</AppScreen>;
}
