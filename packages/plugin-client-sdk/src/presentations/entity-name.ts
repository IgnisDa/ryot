import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { useCallback } from "react";

/** `restriction` is absent where a query excludes restricted entities. */
export type NamedEntity = { readonly name: string; readonly restriction?: null | Message };

/** An entity's title: its name, or its restriction when an app-store client cannot show the name. */
export const useEntityName = () => {
	const t = useT();
	return useCallback(
		(entity: NamedEntity): string => (entity.restriction ? t(entity.restriction) : entity.name),
		[t],
	);
};
