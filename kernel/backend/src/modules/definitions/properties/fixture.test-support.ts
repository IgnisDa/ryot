import { managedAssetItemSchema } from "@ryot-io/contract/schema/core";
import type {
	AppPropertyDefinition,
	PropertySchema,
} from "@ryot-io/contract/schema/property-schema";

const imagePurposes = ["primary", "banner", "avatar", "detail"] as const;

const images = {
	type: "array",
	label: "Images",
	translatable: true,
	description: "Fixture images",
	items: {
		...managedAssetItemSchema,
		properties: {
			...managedAssetItemSchema.properties,
			purpose: {
				type: "enum",
				label: "Purpose",
				description: "Purpose",
				validation: { required: true },
				choices: { kind: "static", values: imagePurposes.map((value) => ({ value })) },
			},
		},
	},
} satisfies AppPropertyDefinition;

export const fixtureExamplePropertiesSchema: PropertySchema = {
	fields: {
		images,
		size: { label: "Size", type: "integer", description: "Size" },
		description: {
			type: "string",
			translatable: true,
			label: "Description",
			description: "Description",
		},
		tags: {
			type: "array",
			label: "Tags",
			description: "Tags",
			items: { label: "Tag", type: "string", description: "Tag" },
		},
	},
};

export const fixtureMemberPropertiesSchema: PropertySchema = {
	fields: {
		images,
		name: { label: "Name", type: "string", description: "Name" },
		description: {
			type: "string",
			translatable: true,
			label: "Description",
			description: "Description",
		},
	},
};

export const fixtureEntityPropertiesSchema: PropertySchema = {
	fields: {
		name: { label: "Name", type: "string", description: "Name", validation: { required: true } },
	},
};
