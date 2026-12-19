import type { AssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import type { SelectedRowsSource } from "@ryot-io/ryotql";

type KeysFor<Row, Value> = string &
	{ [K in keyof Row]-?: NonNullable<Row[K]> extends Value ? K : never }[keyof Row];

export const publishingFields = <Row>(
	source: SelectedRowsSource<Row>,
	publishing: { readonly image: KeysFor<Row, AssetLocator> },
) => ({ publishing, entity: source.fields });
