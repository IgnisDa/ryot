import { catalogMessage } from "../../shared/messages.generated";

export const stringSetting = (
	label: { readonly key: string },
	description: string,
	required = true,
	secret = false,
) => ({
	label,
	description,
	type: "string" as const,
	...(secret ? { secret: true as const } : {}),
	...(required ? { validation: { required: true as const } } : {}),
});

/** A required setting holding the address of the person's own server, which the plugin may call. */
export const serverUrlSetting = (label: { readonly key: string }, description: string) => ({
	...stringSetting(label, description),
	format: { kind: "server-url" as const },
});

const kindSetting = (kind: string) => ({
	defaultValue: kind,
	type: "enum" as const,
	validation: { required: true as const },
	label: catalogMessage("property.provider-kind"),
	description: "Integration provider discriminator",
	hint: catalogMessage("property.provider-kind-hint"),
	choices: { kind: "static" as const, values: [{ value: kind }] },
});

export const providerSettings = (kind: string, fields = {}) => ({
	fields: { kind: kindSetting(kind), ...fields },
});
