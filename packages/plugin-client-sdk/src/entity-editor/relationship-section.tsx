import { EntitySchemaSlug, type PluginPackageId } from "@ryot-io/contract/schema/brands";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, FieldMessage } from "@ryot-io/plugin-ui-sdk";
import {
	describeSchemaFormFields,
	type SchemaAssetRenderer,
	type SchemaAssetUpload,
	SchemaForm,
	schemaFormIcons,
	useSchemaForm,
} from "@ryot-io/plugin-ui-sdk/schema-form";
import { Effect } from "effect";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useRyot, useRyotSchedule } from "../queries/provider";
import {
	type EditorProperties,
	type EditorRelationshipDefinition,
	type EditorRelationshipTarget,
	entityFormValues,
	entityPropertiesPayload,
} from "./model";
import { entityEditorTargetsRecipe } from "./recipes";
import { unsupportedFileUpload } from "./unsupported-upload";

export function RelationshipSection(props: {
	readonly onReorder: () => void;
	readonly packageId: PluginPackageId;
	readonly uploadAsset: SchemaAssetUpload;
	readonly renderAsset: SchemaAssetRenderer;
	readonly errors: ReadonlyMap<string, string>;
	readonly definition: EditorRelationshipDefinition;
	readonly targets: readonly EditorRelationshipTarget[];
	readonly onChange: (targets: readonly EditorRelationshipTarget[]) => void;
}) {
	const { targets, definition } = props;
	const t = useT();
	const definitionName = t(definition.name);
	const fixed = definition.direction === "parent";
	const client = useRyot();
	const schedule = useRyotSchedule();
	const cancel = useRef<undefined | (() => void)>(undefined);
	const [picking, setPicking] = useState(false);
	const [failed, setFailed] = useState(false);
	useEffect(() => () => cancel.current?.(), []);

	const pick = () => {
		const targetSlug = definition.relatedEntitySchemaSlug;
		if (picking) {
			return;
		}
		setPicking(true);
		setFailed(false);
		const reference = client.pluginIdentity(props.packageId);
		cancel.current = schedule.run(
			Effect.gen(function* () {
				const outcome = yield* client.screens.pickEntity({
					schema: {
						slug: EntitySchemaSlug.make(targetSlug),
						owner: { kind: "plugin", pluginId: reference.pluginId },
					},
				});
				if (outcome.kind !== "selected") {
					return;
				}
				const existing = new Set(targets.map(({ entityId }) => entityId));
				const entityIds = [...new Set(outcome.entityIds)].filter((id) => !existing.has(id));
				if (entityIds.length === 0) {
					return;
				}
				const found = yield* client.data.query(
					entityEditorTargetsRecipe({ reference, entitySchemaSlug: targetSlug }),
					{ entityIds },
				);
				const names = new Map(found.map(({ id, name }) => [id, name]));
				props.onChange([
					...targets,
					...entityIds.flatMap((entityId) => {
						const name = names.get(entityId);
						return name === undefined ? [] : [{ name, entityId, properties: {} }];
					}),
				]);
			}).pipe(Effect.catch(() => Effect.sync(() => setFailed(true)))),
			() => setPicking(false),
		);
	};

	return (
		<section aria-label={definitionName} className="flex flex-col gap-2">
			<h3 className="text-body font-semibold text-text">{definitionName}</h3>
			{targets.length === 0 ? (
				<p className="text-label text-text-subtle">
					{t(kernelMessage("sdk.entity-editor.none-added"))}
				</p>
			) : (
				<ul className="m-0 flex list-none flex-col gap-2 p-0">
					{targets.map((target) => (
						<TargetRow
							fixed={fixed}
							target={target}
							key={target.entityId}
							definition={definition}
							onReorder={props.onReorder}
							uploadAsset={props.uploadAsset}
							renderAsset={props.renderAsset}
							error={props.errors.get(target.entityId)}
							onRemove={() =>
								props.onChange(targets.filter(({ entityId }) => entityId !== target.entityId))
							}
							onChange={(properties) =>
								props.onChange(
									targets.map((current) =>
										current.entityId === target.entityId
											? { properties, name: current.name, entityId: current.entityId }
											: current,
									),
								)
							}
						/>
					))}
				</ul>
			)}
			{fixed ? null : (
				<Button
					size="sm"
					onClick={pick}
					loading={picking}
					variant="secondary"
					className="self-start"
					aria-label={t(
						kernelMessage("sdk.entity-editor.add-related", { relationship: definitionName }),
					)}
				>
					{t(kernelMessage("common.action.add"))}
				</Button>
			)}
			{failed ? (
				<FieldMessage>{t(kernelMessage("sdk.entity-editor.add-failed"))}</FieldMessage>
			) : null}
		</section>
	);
}

function TargetRow(props: {
	readonly fixed: boolean;
	readonly onRemove: () => void;
	readonly onReorder: () => void;
	readonly error: string | undefined;
	readonly uploadAsset: SchemaAssetUpload;
	readonly target: EditorRelationshipTarget;
	readonly renderAsset: SchemaAssetRenderer;
	readonly definition: EditorRelationshipDefinition;
	readonly onChange: (properties: EditorProperties) => void;
}) {
	const { target, definition } = props;
	const t = useT();
	const definitionName = t(definition.name);
	const schema = definition.propertiesSchema;
	const form = useSchemaForm({ schemas: [schema], onSubmit: () => undefined });
	const [initialValues] = useState(() => entityFormValues(schema, target.properties));
	useLayoutEffect(() => {
		form.reset({ fields: initialValues });
	}, [form, initialValues]);
	const editable = describeSchemaFormFields(schema, t).fields.length > 0;
	return (
		<li className="flex flex-col gap-2 rounded-lg border border-border-card bg-surface p-3">
			<div className="flex flex-row items-center gap-2">
				<span className="min-w-0 flex-1 truncate text-body font-medium text-text">
					{target.name}
				</span>
				{props.fixed ? null : (
					<Button
						size="sm"
						variant="ghost"
						onClick={props.onRemove}
						aria-label={t(
							kernelMessage("sdk.entity-editor.remove-related", {
								name: target.name,
								relationship: definitionName,
							}),
						)}
					>
						{t(kernelMessage("common.action.remove"))}
					</Button>
				)}
			</div>
			{editable ? (
				<SchemaForm
					form={form}
					schema={schema}
					icons={schemaFormIcons}
					onReorder={props.onReorder}
					uploadAsset={props.uploadAsset}
					renderAsset={props.renderAsset}
					uploadFile={unsupportedFileUpload(t)}
					onChange={() =>
						props.onChange(
							entityPropertiesPayload(
								schema,
								form.state.values.fields,
								"create",
								target.properties,
							),
						)
					}
				/>
			) : null}
			{props.error === undefined ? null : <FieldMessage>{props.error}</FieldMessage>}
		</li>
	);
}
