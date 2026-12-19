import { APPLICATION_HEADER } from "@ryot-io/contract/modules/applications/profiles";

export const readAppId = () =>
	typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("app");
export const appHeaders = (): Record<string, string> => {
	const id = readAppId();
	return id === null ? {} : { [APPLICATION_HEADER]: id };
};
