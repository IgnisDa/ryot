import type { PluginClientCapability } from "@ryot-io/contract/modules/plugins/manifest/client";
import type { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { Array as Arr } from "effect";

export const capabilityDetails: Record<PluginClientCapability, Message> = {
	haptics: kernelMessage("client.permissions.detail.haptics"),
	"keep-awake": kernelMessage("client.permissions.detail.keep-awake"),
	"file-sharing": kernelMessage("client.permissions.detail.file-sharing"),
	"live-activities": kernelMessage("client.permissions.detail.live-activities"),
	"scheduled-alerts": kernelMessage("client.permissions.detail.scheduled-alerts"),
};

const capabilityQuestions: Record<PluginClientCapability, (name: string) => Message> = {
	haptics: (name) => kernelMessage("client.permissions.ask.haptics", { name }),
	"keep-awake": (name) => kernelMessage("client.permissions.ask.keep-awake", { name }),
	"file-sharing": (name) => kernelMessage("client.permissions.ask.file-sharing", { name }),
	"live-activities": (name) => kernelMessage("client.permissions.ask.live-activities", { name }),
	"scheduled-alerts": (name) => kernelMessage("client.permissions.ask.scheduled-alerts", { name }),
};

export const capabilitiesQuestion = (
	[first, ...rest]: Arr.NonEmptyReadonlyArray<PluginClientCapability>,
	name: string,
): Message =>
	rest.length === 0
		? capabilityQuestions[first](name)
		: kernelMessage("client.permissions.ask.several", { name });
