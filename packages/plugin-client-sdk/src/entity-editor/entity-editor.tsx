import type { AssetLocator, ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import type { EntityEditorSaveRequest } from "@ryot-io/contract/modules/entities/editor";
import type { EntityEditorDeclaration } from "@ryot-io/contract/modules/plugins/manifest/entity-schemas";
import { relationshipEnds } from "@ryot-io/contract/modules/relationships/orientation";
import { EntityId, EntitySchemaSlug, type PluginPackageId } from "@ryot-io/contract/schema/brands";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, DestructiveConfirmation, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { Form, submitForm, useAppForm } from "@ryot-io/plugin-ui-sdk/form";
import {
	SchemaForm,
	type SchemaFormValues,
	useSchemaForm,
	validateSchemaFormValues,
} from "@ryot-io/plugin-ui-sdk/schema-form";
import { readAllPages } from "@ryot-io/ryotql/paging";
import { Effect } from "effect";
import { useId, useLayoutEffect, useRef, useState } from "react";

import { ManagedAssetProvider } from "../assets/provider";
import { AssetImage, useSchemaAssetUpload } from "../assets/schema-form";
import type { RyotClient } from "../client/client";
import { PluginScreenFrame } from "../plugin-screen";
import { createRyotQuery } from "../queries/definitions";
import { useRyotQuery } from "../queries/hooks";
import { usePluginNavigation, useRyot, useRyotSchedule } from "../queries/provider";
import {
	buildSubmission,
	type EditorProperties,
	type EditorRelationshipDefinition,
	type EditorRelationshipTarget,
	type EditorRelationshipTargets,
	entityFormValues,
	entityPropertiesPayload,
	entityRelationshipPayload,
	managedAssetsOf,
} from "./model";
import {
	entityEditorEntityDefinitionRecipe,
	entityEditorEntityRecipe,
	entityEditorRelationshipDefinitionsRecipe,
	entityEditorRelationshipsRecipe,
	entityEditorTargetsRecipe,
} from "./recipes";
import { RelationshipSection } from "./relationship-section";
import { retryableEntityEditorSaveRequest } from "./request";
import { unsupportedFileUpload } from "./unsupported-upload";

export type EntityEditorProps = {
	readonly onCancel: () => void;
	readonly onDeleted: () => void;
	readonly mode: EntityEditorMode;
	readonly entitySchemaSlug: string;
	readonly packageId: PluginPackageId;
	readonly onSaved: (entityId: string, parentEntityId: string | undefined) => void;
};

type DefinitionsInput = { readonly entitySchemaSlug: string; readonly packageId: PluginPackageId };

type EntityEditorMode =
	| { readonly kind: "edit"; readonly entityId: string }
	| {
			readonly kind: "create";
			readonly initialName?: string;
			readonly seedEntityId?: string;
			readonly initialProperties?: EditorProperties;
			readonly parents?: Readonly<Record<string, string>>;
	  };

type SourceInput = DefinitionsInput & {
	readonly editorId: string;
	readonly forEdit: boolean;
	readonly entityId: null | string;
	readonly parents: Readonly<Record<string, string>>;
	readonly relationships: readonly Pick<
		EditorRelationshipDefinition,
		"slug" | "direction" | "relatedEntitySchemaSlug"
	>[];
};

const definitionsQuery = createRyotQuery(
	({ input, client }: { readonly client: RyotClient; readonly input: DefinitionsInput }) =>
		Effect.gen(function* () {
			const reference = client.pluginIdentity(input.packageId);
			const entity = yield* client.data.query(
				entityEditorEntityDefinitionRecipe({ reference, slug: input.entitySchemaSlug }),
				{},
			);
			const declared = entity.editor?.relationships ?? [];
			const found =
				declared.length === 0
					? []
					: yield* client.data.query(
							entityEditorRelationshipDefinitionsRecipe({
								reference,
								slugs: declared.map(({ slug }) => slug),
							}),
							{},
						);
			const relationships = declared.flatMap(({ name, slug, leading, direction }) => {
				const definition = found.find((candidate) => candidate.slug === slug);
				if (definition === undefined) {
					return [];
				}
				const related = definition[`${relationshipEnds(direction).related}EntitySchemaSlug`];
				return related === null
					? []
					: [
							{
								slug,
								direction,
								leading: leading === true,
								name: name ?? definition.name,
								relatedEntitySchemaSlug: related,
								propertiesSchema: definition.propertiesSchema,
							},
						];
			});
			return { entity, relationships };
		}),
);

const sourceQuery = createRyotQuery(
	({ input, client }: { readonly client: RyotClient; readonly input: SourceInput }) =>
		Effect.gen(function* () {
			const reference = client.pluginIdentity(input.packageId);
			const relationships: Record<string, EditorRelationshipTarget[]> = Object.fromEntries(
				input.relationships.map(({ slug }) => [slug, []]),
			);
			for (const definition of input.relationships) {
				const parentId = input.parents[definition.slug];
				if (definition.direction !== "parent" || parentId === undefined) {
					continue;
				}
				const [parent] = yield* client.data.query(
					entityEditorTargetsRecipe({
						reference,
						entitySchemaSlug: definition.relatedEntitySchemaSlug,
					}),
					{ entityIds: [EntityId.make(parentId)] },
				);
				if (parent !== undefined) {
					relationships[definition.slug] = [
						{ properties: {}, name: parent.name, entityId: parent.id },
					];
				}
			}
			if (input.entityId === null) {
				return { entity: null, relationships };
			}
			const entityId = input.entityId;
			const entity = yield* client.data.query(
				entityEditorEntityRecipe({ reference, entitySchemaSlug: input.entitySchemaSlug }),
				{ entityId },
			);
			if (entity === null) {
				return { entity: null, relationships };
			}
			const rows = yield* Effect.forEach(["outgoing", "incoming"] as const, (direction) => {
				const slugs = input.relationships
					.filter(
						(definition) => (definition.direction === "outgoing") === (direction === "outgoing"),
					)
					.map(({ slug }) => slug);
				return slugs.length === 0
					? Effect.succeed([])
					: readAllPages((after) =>
							client.data.query(
								entityEditorRelationshipsRecipe({ slugs, direction, reference }),
								{ entityId },
								{ pages: { relationships: { after } } },
							),
						).pipe(Effect.map(({ items }) => items));
			});
			const visible = rows
				.flat()
				.filter(({ ownership }) => !input.forEdit || ownership === "own")
				.sort(
					(left, right) => Number(left.ownership !== "own") - Number(right.ownership !== "own"),
				);
			for (const row of visible) {
				const targets = relationships[row.slug] ?? [];
				if (!targets.some(({ entityId: related }) => related === row.entityId)) {
					targets.push({ name: row.name, entityId: row.entityId, properties: row.properties });
				}
				relationships[row.slug] = targets;
			}
			return { entity, relationships };
		}),
	{ cancelOnUnmount: true },
);

const renderAsset = (asset: AssetLocator) => <AssetImage asset={asset} />;

type DeleteStatus =
	| { readonly kind: "idle" }
	| { readonly kind: "saving" }
	| { readonly kind: "error"; readonly message: Text };

export function EntityEditor(props: EntityEditorProps) {
	const t = useT();
	const { packageId, entitySchemaSlug } = props;
	const definitions = useRyotQuery(definitionsQuery, { packageId, entitySchemaSlug });
	if (definitions.isError) {
		return <LoadFailure onRetry={() => definitions.refetch()} />;
	}
	if (definitions.data === undefined) {
		return (
			<StatusMessage tone="pending">{t(kernelMessage("common.status.loading"))}</StatusMessage>
		);
	}
	if (definitions.data.entity.editor === null) {
		return (
			<StatusMessage tone="error">
				{t(kernelMessage("sdk.entity-editor.not-editable"))}
			</StatusMessage>
		);
	}
	return <EntityEditorSource {...props} definitions={definitions.data} />;
}

export function EntityEditorScreen(
	props: Omit<EntityEditorProps, "onSaved" | "onCancel" | "onDeleted"> & {
		/** Where to go with a new entity, in place of its page. */
		readonly onCreated?: undefined | ((entityId: string) => void);
	},
) {
	const { packageId, entitySchemaSlug } = props;
	const client = useRyot();
	const navigation = usePluginNavigation();
	const definitions = useRyotQuery(definitionsQuery, { packageId, entitySchemaSlug });
	const entity = definitions.data?.entity;
	const title =
		(props.mode.kind === "create" ? entity?.editor?.createTitle : undefined) ??
		entity?.name ??
		null;
	return (
		<PluginScreenFrame title={title}>
			<EntityEditor
				{...props}
				onCancel={() => navigation.back()}
				onDeleted={() => navigation.back()}
				onSaved={(entityId, parentEntityId) => {
					if (props.onCreated !== undefined && props.mode.kind === "create") {
						props.onCreated(entityId);
					} else if (parentEntityId === undefined) {
						client.navigation.replace({ entityId, kind: "entity" });
					} else {
						navigation.back();
					}
				}}
			/>
		</PluginScreenFrame>
	);
}

function LoadFailure(props: { readonly onRetry: () => void }) {
	const t = useT();
	return (
		<div className="flex flex-col items-start gap-3">
			<StatusMessage tone="error">
				{t(kernelMessage("sdk.entity-editor.load-failed"))}
			</StatusMessage>
			<Button variant="secondary" onClick={props.onRetry}>
				{t(kernelMessage("common.action.try-again"))}
			</Button>
		</div>
	);
}

function EntityEditorSource(
	props: EntityEditorProps & {
		readonly definitions: Parameters<typeof EntityEditorForm>[0]["definitions"];
	},
) {
	const t = useT();
	const { mode, packageId, definitions, entitySchemaSlug } = props;
	const editorId = useId();
	const forEdit = mode.kind === "edit";
	const entityId = mode.kind === "edit" ? mode.entityId : (mode.seedEntityId ?? null);
	const source = useRyotQuery(
		sourceQuery,
		{
			forEdit,
			editorId,
			entityId,
			packageId,
			entitySchemaSlug,
			parents: (mode.kind === "create" ? mode.parents : undefined) ?? {},
			relationships: definitions.relationships.map(
				({ slug, direction, relatedEntitySchemaSlug }) => ({
					slug,
					direction,
					relatedEntitySchemaSlug,
				}),
			),
		},
		{ refreshOnMutation: false },
	);
	if (source.isError) {
		return <LoadFailure onRetry={() => source.refetch()} />;
	}
	if (source.data === undefined) {
		return (
			<StatusMessage tone="pending">{t(kernelMessage("common.status.loading"))}</StatusMessage>
		);
	}
	if (entityId !== null && source.data.entity === null) {
		return (
			<StatusMessage tone="error">
				{t(kernelMessage("sdk.entity-editor.unavailable"))}
			</StatusMessage>
		);
	}
	if (forEdit && source.data.entity?.canEdit !== true) {
		return (
			<StatusMessage tone="error">
				{t(kernelMessage("sdk.entity-editor.not-editable"))}
			</StatusMessage>
		);
	}
	return <EntityEditorForm {...props} source={source.data} definitions={definitions} />;
}

function EntityEditorForm(
	props: EntityEditorProps & {
		readonly source: {
			readonly relationships: EditorRelationshipTargets;
			readonly entity: null | {
				readonly name: string;
				readonly updatedAt: string;
				readonly properties: EditorProperties;
			};
		};
		readonly definitions: {
			readonly relationships: readonly EditorRelationshipDefinition[];
			readonly entity: {
				readonly name: Message;
				readonly propertiesSchema: PropertySchema;
				readonly editor: null | EntityEditorDeclaration;
			};
		};
	},
) {
	const client = useRyot();
	const schedule = useRyotSchedule();
	const t = useT();
	const reorderFeedback = () => {
		schedule.run(
			client.device({ action: "haptic", kind: "selection" }).pipe(Effect.ignore),
			() => undefined,
		);
	};
	const { mode, source, definitions } = props;
	const attempt = useRef<undefined | EntityEditorSaveRequest>(undefined);
	const schema = definitions.entity.propertiesSchema;
	const formMode = mode.kind === "edit" ? "edit" : "create";
	const stored = source.entity?.properties ?? {};
	const nameInput = useRef<HTMLInputElement>(null);
	const [saveError, setSaveError] = useState<Text>();
	const [relationships, setRelationships] = useState<EditorRelationshipTargets>(
		source.relationships,
	);
	const [rowErrors, setRowErrors] = useState<ReadonlyMap<string, string>>(new Map());
	const relationshipAssets = () =>
		definitions.relationships.flatMap((definition) =>
			(relationships[definition.slug] ?? []).flatMap((target) =>
				managedAssetsOf(target.properties, definition.propertiesSchema),
			),
		);
	const [managed, setManaged] = useState<readonly ManagedAssetLocator[]>(
		managedAssetsOf(stored, schema),
	);

	const parentEntityId = definitions.relationships
		.flatMap((definition) =>
			definition.direction === "parent" ? (source.relationships[definition.slug] ?? []) : [],
		)
		.at(0)?.entityId;
	const relationshipErrors = () => {
		const errors = new Map<string, string>();
		for (const definition of definitions.relationships) {
			for (const target of relationships[definition.slug] ?? []) {
				const message = [
					...validateSchemaFormValues(
						definition.propertiesSchema,
						entityFormValues(definition.propertiesSchema, target.properties),
						t,
					).values(),
				][0];
				if (message !== undefined) {
					errors.set(target.entityId, message);
				}
			}
		}
		return errors;
	};
	const save = (name: string, values: SchemaFormValues) => {
		setSaveError(undefined);
		const properties = entityPropertiesPayload(schema, values, formMode, stored);
		const submission = buildSubmission({
			name,
			properties,
			relationships,
			entitySchema: {
				slug: EntitySchemaSlug.make(props.entitySchemaSlug),
				owner: { kind: "plugin", pluginId: client.pluginIdentity(props.packageId).pluginId },
			},
			target:
				mode.kind === "edit" && source.entity !== null
					? {
							kind: "update",
							entityId: EntityId.make(mode.entityId),
							expected: {
								name: source.entity.name,
								updatedAt: source.entity.updatedAt,
								properties: { ...source.entity.properties },
								relationships: entityRelationshipPayload(source.relationships),
							},
						}
					: { kind: "create" },
		});
		const request = retryableEntityEditorSaveRequest(
			attempt.current,
			submission,
			new Date(schedule.now()),
		);
		attempt.current = request;
		return client.entities.save(request).pipe(
			Effect.match({
				onFailure: () => setSaveError(t(kernelMessage("sdk.entity-editor.save-failed"))),
				onSuccess: (output) => {
					if (output.kind === "saved") {
						props.onSaved(output.entityId, parentEntityId);
						return;
					}
					setSaveError(
						output.kind === "invalid"
							? t(output.reason)
							: t(kernelMessage("sdk.entity-editor.stale")),
					);
				},
			}),
		);
	};

	const schemaForm = useSchemaForm({
		mode: formMode,
		schemas: [schema],
		// SchemaForm submits itself on Enter in its last field; route that through the editor form, which
		// submits this form in turn.
		onSubmit: () => submitForm(form),
	});
	const form = useAppForm({
		onSubmitInvalid: () => nameInput.current?.focus(),
		defaultValues: {
			name: (mode.kind === "create" ? mode.initialName : undefined) ?? source.entity?.name ?? "",
		},
		onSubmit: ({ value }) =>
			Effect.runPromise(
				Effect.promise(() => schemaForm.handleSubmit()).pipe(
					Effect.flatMap((issues) => {
						const errors = relationshipErrors();
						setRowErrors(errors);
						return issues.length > 0 || errors.size > 0
							? Effect.void
							: save(value.name, schemaForm.state.values.fields);
					}),
				),
			),
	});

	const deleteTrigger = useRef<HTMLButtonElement>(null);
	const deleteAttempt = useRef<undefined | EntityEditorSaveRequest>(undefined);
	const [deleting, setDeleting] = useState<null | DeleteStatus>(null);
	const confirmDelete = () => {
		if (mode.kind !== "edit" || source.entity === null) {
			return;
		}
		setDeleting({ kind: "saving" });
		const request = retryableEntityEditorSaveRequest(
			deleteAttempt.current,
			{
				action: "delete",
				entityId: EntityId.make(mode.entityId),
				expectedUpdatedAt: source.entity.updatedAt,
				entitySchema: {
					slug: EntitySchemaSlug.make(props.entitySchemaSlug),
					owner: { kind: "plugin", pluginId: client.pluginIdentity(props.packageId).pluginId },
				},
			},
			new Date(schedule.now()),
		);
		deleteAttempt.current = request;
		schedule.run(
			client.entities.save(request).pipe(
				Effect.match({
					onFailure: () =>
						setDeleting({
							kind: "error",
							message: t(kernelMessage("sdk.entity-editor.delete-failed")),
						}),
					onSuccess: (output) => {
						if (output.kind === "deleted") {
							props.onDeleted();
							return;
						}
						setDeleting({
							kind: "error",
							message:
								output.kind === "invalid"
									? t(output.reason)
									: t(kernelMessage("sdk.entity-editor.stale")),
						});
					},
				}),
			),
			() => undefined,
		);
	};

	const [initialValues] = useState(() =>
		entityFormValues(schema, {
			...stored,
			...(mode.kind === "create" ? mode.initialProperties : undefined),
		}),
	);
	useLayoutEffect(() => {
		schemaForm.reset({ fields: initialValues });
	}, [schemaForm, initialValues]);

	const uploadAsset = useSchemaAssetUpload();
	const relationshipSections = (leading: boolean) =>
		definitions.relationships
			.filter((definition) => definition.leading === leading)
			.map((definition) => (
				<RelationshipSection
					errors={rowErrors}
					key={definition.slug}
					definition={definition}
					uploadAsset={uploadAsset}
					renderAsset={renderAsset}
					packageId={props.packageId}
					onReorder={reorderFeedback}
					targets={relationships[definition.slug] ?? []}
					onChange={(targets) =>
						setRelationships((current) => ({ ...current, [definition.slug]: targets }))
					}
				/>
			));

	return (
		<Form
			form={form}
			label={t(definitions.entity.name)}
			className="mx-auto flex w-full max-w-2xl flex-col gap-5"
		>
			<form.Field
				name="name"
				validators={[
					{
						triggers: ["change", "blur"],
						run: ({ value }) =>
							value.trim() === "" ? t(kernelMessage("sdk.entity-editor.name-required")) : undefined,
					},
				]}
			>
				{(field) => (
					<field.TextField ref={nameInput} label={t(kernelMessage("sdk.entity-editor.name"))} />
				)}
			</form.Field>
			<ManagedAssetProvider assets={[...managed, ...relationshipAssets()]}>
				{relationshipSections(true)}
				<SchemaForm
					schema={schema}
					mode={formMode}
					form={schemaForm}
					uploadAsset={uploadAsset}
					renderAsset={renderAsset}
					onReorder={reorderFeedback}
					uploadFile={unsupportedFileUpload(t)}
					leading={definitions.entity.editor?.leadingFields}
					hidden={definitions.entity.editor?.providerFields}
					onChange={() =>
						setManaged(
							managedAssetsOf(
								entityPropertiesPayload(schema, schemaForm.state.values.fields, formMode, stored),
								schema,
							),
						)
					}
				/>
				{relationshipSections(false)}
			</ManagedAssetProvider>
			{saveError === undefined ? null : <StatusMessage tone="error">{saveError}</StatusMessage>}
			<form.Subscribe selector={(state) => state.isSubmitting}>
				{(isSubmitting) => (
					<div className="flex flex-row justify-end gap-2">
						{mode.kind === "edit" && definitions.entity.editor?.deletable === true ? (
							<Button
								variant="danger"
								ref={deleteTrigger}
								className="mr-auto"
								disabled={isSubmitting}
								onClick={() => setDeleting({ kind: "idle" })}
							>
								{t(kernelMessage("common.action.delete"))}
							</Button>
						) : null}
						<Button variant="ghost" disabled={isSubmitting} onClick={props.onCancel}>
							{t(kernelMessage("common.action.cancel"))}
						</Button>
						<form.SubmitButton>
							{t(
								kernelMessage(
									mode.kind === "create" ? "sdk.entity-editor.create" : "common.action.save",
								),
							)}
						</form.SubmitButton>
					</div>
				)}
			</form.Subscribe>
			{deleting === null ? null : (
				<DestructiveConfirmation
					onConfirm={confirmDelete}
					triggerRef={deleteTrigger}
					onClose={() => setDeleting(null)}
					pending={deleting.kind === "saving"}
					actionLabel={t(kernelMessage("common.action.delete"))}
					pendingLabel={t(kernelMessage("common.status.deleting"))}
					title={t(kernelMessage("sdk.entity-editor.delete-title"))}
					detail={t(kernelMessage("sdk.entity-editor.delete-detail"))}
					errorMessage={deleting.kind === "error" ? deleting.message : undefined}
				/>
			)}
		</Form>
	);
}
