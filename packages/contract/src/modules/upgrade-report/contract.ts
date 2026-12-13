import { Message } from "@ryot-io/i18n/message";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api";

import { AuthMiddleware } from "../../auth-middleware";
import { EntityId } from "../../schema/brands";

export const UpgradeStatus = Schema.Literals(["transferred", "pending", "attention", "omitted"]);
export type UpgradeStatus = typeof UpgradeStatus.Type;
export const UpgradeRow = Schema.Struct({
	label: Message,
	key: Schema.String,
	status: UpgradeStatus,
	reason: Schema.NullOr(Message),
	entityId: Schema.NullOr(EntityId),
	remedy: Schema.NullOr(Schema.Literals(["imports", "preferences"])),
});
export type UpgradeRow = typeof UpgradeRow.Type;
export const UpgradeReport = Schema.Struct({
	rows: Schema.Array(UpgradeRow),
	nextOffset: Schema.NullOr(Schema.Int),
	totals: Schema.Struct({
		omitted: Schema.Int,
		pending: Schema.Int,
		attention: Schema.Int,
		transferred: Schema.Int,
	}),
});
export type UpgradeReport = typeof UpgradeReport.Type;
export const UpgradeQuery = Schema.Struct({
	status: Schema.optional(UpgradeStatus),
	offset: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2147483647 }))),
});
export const UpgradeReportGroup = HttpApiGroup.make("upgradeReport")
	.annotate(OpenApi.Description, "Personal upgrade outcomes.")
	.add(
		HttpApiEndpoint.get("list", "/upgrade-report", {
			query: UpgradeQuery,
			success: UpgradeReport,
		}).annotate(
			OpenApi.Description,
			"Read the signed-in account's upgrade totals and a page of individual outcomes.",
		),
	)
	.middleware(AuthMiddleware);
