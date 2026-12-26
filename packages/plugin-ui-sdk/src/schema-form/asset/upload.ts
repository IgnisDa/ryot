import type { AssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import type { Text } from "@ryot-io/i18n/text";

export type SchemaAssetUploadOutcome =
	| { readonly message: Text; readonly kind: "failed" }
	| { readonly kind: "uploaded"; readonly asset: AssetLocator };

export type SchemaAssetUpload = (request: {
	readonly source: Blob;
	readonly fileName: string;
	readonly contentType: string;
}) => Promise<SchemaAssetUploadOutcome>;
