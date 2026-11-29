import type { ManifestText } from "@ryot-app/contract/modules/plugins/manifest-text";

type FieldText = { readonly hint: ManifestText; readonly label: ManifestText };

type UploadInput = FieldText & {
	readonly description: string;
	readonly allowedFileExtensions: string[];
};

export const uploadInputSchema = ({
	hint,
	label,
	description,
	allowedFileExtensions,
}: UploadInput) => ({
	unknownKeys: "strict" as const,
	fields: {
		uploadToken: {
			hint,
			label,
			position: 0,
			description,
			type: "string" as const,
			format: { allowedFileExtensions, kind: "upload" as const },
			validation: { minLength: 1 as const, required: true as const },
		},
	},
});

export const timezoneInputField = ({ hint, label }: FieldText) => ({
	hint,
	label,
	position: 1,
	type: "string" as const,
	format: { kind: "timezone" as const },
	validation: { required: true as const },
	description: "Timezone the export's dates were recorded in",
});

export const timezoneUploadInputSchema = (upload: UploadInput, timezone: FieldText) => {
	const base = uploadInputSchema(upload);
	return { ...base, fields: { ...base.fields, timezone: timezoneInputField(timezone) } };
};
