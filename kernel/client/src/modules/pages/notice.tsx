import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";

import { useClearClientPageDocument } from "#/modules/pages/documents/state";
import { AppScreen } from "#/modules/shell/app-screen";

export function ClientPageNotice(props: { readonly title: Message }) {
	const t = useT();
	useClearClientPageDocument();
	return <AppScreen title={t(props.title)}>{null}</AppScreen>;
}
