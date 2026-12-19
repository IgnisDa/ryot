import { CONTENT_RESTRICTION_HEADER } from "@ryot-io/contract/oauth";

import { isNativePlatform } from "#/modules/navigation/native-navigation";

export const contentRestrictionHeaders = (): Record<string, string> =>
	isNativePlatform() ? { [CONTENT_RESTRICTION_HEADER]: "restricted" } : {};
