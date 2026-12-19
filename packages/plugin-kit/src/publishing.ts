import type { AssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import type { PublicationPlot } from "@ryot-io/contract/modules/publishing/schemas";
import type { SelectedRowsSource } from "@ryot-io/ryotql";

type KeysFor<Row, Value> = string &
	{ [K in keyof Row]-?: NonNullable<Row[K]> extends Value ? K : never }[keyof Row];

export const publishingFields = <Row>(
	source: SelectedRowsSource<Row>,
	publishing: {
		readonly image?: KeysFor<Row, AssetLocator>;
		readonly detail?: KeysFor<Row, string | number>;
	},
) => ({ publishing, entity: source.fields });

export const publishingPlot = (
	marks: PublicationPlot["marks"],
	emphasis: PublicationPlot["emphasis"],
): PublicationPlot => ({ marks, emphasis });
