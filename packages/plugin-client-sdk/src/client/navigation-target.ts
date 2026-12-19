import { SavedViewReference } from "@ryot-io/contract/modules/plugins/references";
import { EntityId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { strictStruct } from "@ryot-io/contract/schema/utils";
import { KernelPage, ShareTarget } from "@ryot-io/plugin-client-contract";
import { Schema } from "effect";

export const RyotNavigationTarget = Schema.Union([
	strictStruct({ packageId: PluginPackageId, kind: Schema.Literal("plugin-preferences") }),
	strictStruct({ entityId: EntityId, kind: Schema.Literal("entity") }),
	strictStruct({ reference: SavedViewReference, kind: Schema.Literal("saved-view") }),
	ShareTarget,
	strictStruct({ page: KernelPage, kind: Schema.Literal("kernel-page") }),
	strictStruct({
		path: Schema.String,
		packageId: PluginPackageId,
		kind: Schema.Literal("plugin-route"),
		search: Schema.optional(Schema.Record(Schema.String, Schema.String)),
	}),
]);

export type RyotNavigationTarget = Schema.Codec.Encoded<typeof RyotNavigationTarget>;
