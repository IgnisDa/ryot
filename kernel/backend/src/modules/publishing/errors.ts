import { SharingError } from "@ryot-io/contract/modules/publishing/schemas";
import { EntitlementRequired } from "@ryot-io/contract/schema/entitlement";
import { kernelMessage } from "@ryot-io/kernel-messages/message";

const reasons = {
	pro: kernelMessage("error.publishing.pro"),
	empty: kernelMessage("error.publishing.empty"),
	large: kernelMessage("error.publishing.large"),
	limit: kernelMessage("error.publishing.limit"),
	stale: kernelMessage("error.publishing.stale"),
	title: kernelMessage("error.publishing.title"),
	expiry: kernelMessage("error.publishing.expiry"),
	address: kernelMessage("error.publishing.address"),
	changed: kernelMessage("error.publishing.changed"),
	disabled: kernelMessage("error.publishing.disabled"),
	unavailable: kernelMessage("error.publishing.unavailable"),
} as const satisfies Record<SharingError["code"], unknown>;

export const sharingError = (code: SharingError["code"]) =>
	new SharingError({ code, reason: reasons[code] });
export const unavailable = () => sharingError("unavailable");
export const asSharingError = (error: unknown) => {
	if (error instanceof SharingError) {
		return error;
	}
	return error instanceof EntitlementRequired ? sharingError("pro") : unavailable();
};
