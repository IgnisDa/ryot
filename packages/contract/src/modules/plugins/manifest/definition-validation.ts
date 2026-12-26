import { Schema } from "effect";

import { relationshipEnds } from "../../relationships/orientation";
import { mapScalarExpression, pluginIdentityReferences } from "../../ryotql/authored";
import {
	rowSourceAliases,
	rowSourceDocument,
	rowSourceProjectedKeys,
} from "../../ryotql/row-source";
import { AuthoredSavedViewSubject } from "../../saved-views/schemas";
import {
	identityTupleKey,
	type PluginIdentityReference,
	pluginPackageKey,
	type PluginPackageReference,
} from "../references";
import type { PluginEntitySchema } from "./entity-schemas";
import type { AuthoredPluginManifestFields, PluginManifestFields } from "./fields";
import type { PluginCalendarSource } from "./queries";
import type { PluginSignalSchedule, PluginSignalSchema } from "./signals";

/** Each fold's subject has no other fold, and a subject of the plugin's own is one of its entity schemas. */
export const hasValidFoldSubjects = (manifest: typeof PluginManifestFields.Type) => {
	const subjects = manifest.folds.map(({ subject: { owner, entitySchemaSlug } }) =>
		identityTupleKey(
			owner.kind,
			owner.kind === "package" ? pluginPackageKey(owner) : null,
			entitySchemaSlug,
		),
	);
	return (
		new Set(subjects).size === subjects.length &&
		manifest.folds.every(
			({ subject }) =>
				subject.owner.kind !== "self" ||
				manifest.entitySchemas.some(({ slug }) => slug === subject.entitySchemaSlug),
		)
	);
};

const authoredPackageReferences = (
	manifest: Pick<typeof PluginManifestFields.Type, "queries"> &
		Partial<Pick<typeof PluginManifestFields.Type, "hooks" | "folds">> &
		Pick<
			typeof AuthoredPluginManifestFields.Type,
			"savedViews" | "entitySchemas" | "calendarSources" | "signalSchedules"
		>,
) => {
	const references: PluginPackageReference[] = [];
	const collect = (reference: PluginIdentityReference) => {
		if (reference.kind === "package") {
			references.push(reference);
		}
		return reference;
	};
	const documents = [
		...Object.values(manifest.queries ?? {}).flatMap((query) =>
			query.kind === "document" ? [query.document] : [],
		),
		...manifest.savedViews.flatMap(({ dataSources }) =>
			dataSources === null ? [] : [dataSources],
		),
		...[...(manifest.calendarSources ?? []), ...(manifest.signalSchedules ?? [])].map(({ query }) =>
			rowSourceDocument(query),
		),
	];
	for (const document of documents) {
		pluginIdentityReferences(document).forEach(collect);
	}
	const isSavedViewSubject = Schema.is(AuthoredSavedViewSubject);
	const owners = [
		...(manifest.hooks ?? []).flatMap(({ targets }) => targets.map(({ owner }) => owner)),
		...(manifest.folds ?? []).flatMap(({ events, subject, entityProperties }) =>
			[subject, ...events, ...entityProperties].map(({ owner }) => owner),
		),
		...manifest.savedViews.flatMap((view) =>
			view.renderer.kind === "kernel" &&
			"subject" in view.settings &&
			isSavedViewSubject(view.settings.subject)
				? view.settings.subject.schemas.map(({ owner }) => owner)
				: [],
		),
		...[...(manifest.calendarSources ?? []), ...(manifest.signalSchedules ?? [])].flatMap(
			({ subject }) => subject.schemas.map(({ owner }) => owner),
		),
	];
	for (const owner of owners) {
		if (owner.kind === "package") {
			references.push(owner);
		}
	}
	for (const { browse } of manifest.entitySchemas) {
		for (const field of browse?.fields ?? []) {
			if (field.kind === "value" || field.kind === "sort") {
				mapScalarExpression(field.expression, { reference: collect });
			}
			if (field.kind === "value" && field.sortExpression !== undefined) {
				mapScalarExpression(field.sortExpression, { reference: collect });
			}
		}
	}
	return references;
};

export const declaredDependencies = Schema.makeFilter(
	(
		manifest: Parameters<typeof authoredPackageReferences>[0] &
			Pick<typeof AuthoredPluginManifestFields.Type, "dependencies">,
	) => {
		const declared = Object.values(manifest.dependencies ?? {});
		const undeclared = authoredPackageReferences(manifest).find(
			({ scope, packageId }) =>
				!declared.some(
					(dependency) => dependency.packageId === packageId && dependency.scope === scope,
				),
		);
		return (
			undeclared === undefined ||
			`Referenced ${undeclared.scope} package '${undeclared.packageId}' must be a declared dependency`
		);
	},
);

export const uniqueSlugs = (declarations: readonly { readonly slug: string }[]) =>
	new Set(declarations.map(({ slug }) => slug)).size === declarations.length;

const hasValidCalendarSource = ({
	art,
	done,
	opens,
	query,
	caption,
	startAt,
	subject,
}: PluginCalendarSource) => {
	const projected = rowSourceProjectedKeys(query);
	return (
		rowSourceAliases(query).has(subject.entityAlias) &&
		[startAt, art, done, opens, ...Object.values(caption?.params ?? {})].every(
			(key) => key === undefined || projected.has(key),
		)
	);
};

const hasValidSignalSchedule = (
	{ query, dueAt, signal, subject, freshness, occurrence, properties }: PluginSignalSchedule,
	signalSchemas: ReadonlyArray<PluginSignalSchema>,
) => {
	const projected = rowSourceProjectedKeys(query);
	return (
		rowSourceAliases(query).has(subject.entityAlias) &&
		signalSchemas.some(
			({ slug, audiencePolicy }) => slug === signal && audiencePolicy.kind === "actor",
		) &&
		[dueAt, occurrence, freshness?.confirmedAt, ...Object.values(properties)].every(
			(key) => key === undefined || projected.has(key),
		)
	);
};

const hasValidRestriction = ({
	restriction,
	propertiesSchema,
}: Pick<PluginEntitySchema, "restriction" | "propertiesSchema">) =>
	restriction === undefined ||
	(propertiesSchema.fields[restriction.property]?.type === "boolean" &&
		(restriction.retainedProperties ?? []).every(
			(key) => key !== restriction.property && Object.hasOwn(propertiesSchema.fields, key),
		));

const hasValidEditorFields = ({
	editor,
	propertiesSchema: { fields },
}: Pick<PluginEntitySchema, "editor" | "propertiesSchema">) => {
	const providerFields = editor?.providerFields ?? [];
	return (
		(editor?.leadingFields ?? []).every(
			(key) => Object.hasOwn(fields, key) && !providerFields.includes(key),
		) &&
		providerFields.every(
			(key) => fields[key] !== undefined && fields[key].validation?.required !== true,
		)
	);
};

export const hasValidLocalDeclarations = (
	manifest: Omit<typeof AuthoredPluginManifestFields.Type, "queries">,
) => {
	const calendarSources = manifest.calendarSources ?? [];
	const signalSchedules = manifest.signalSchedules ?? [];
	if (
		![
			manifest.entitySchemas,
			manifest.relationshipSchemas,
			manifest.signalSchemas,
			manifest.savedViews,
			calendarSources,
			signalSchedules,
			manifest.crons,
		].every(uniqueSlugs) ||
		!calendarSources.every(hasValidCalendarSource) ||
		!signalSchedules.every((schedule) => hasValidSignalSchedule(schedule, manifest.signalSchemas))
	) {
		return false;
	}
	const entities = new Set(manifest.entitySchemas.map(({ slug }) => slug));
	const relationships = new Set(manifest.relationshipSchemas.map(({ slug }) => slug));
	const hasValidEditor = ({ slug, editor }: Pick<PluginEntitySchema, "slug" | "editor">) =>
		editor === undefined ||
		(new Set(editor.relationships.map((relationship) => relationship.slug)).size ===
			editor.relationships.length &&
			editor.relationships.every((declared) =>
				manifest.relationshipSchemas.some(
					(relationship) =>
						relationship.slug === declared.slug &&
						relationship[`${relationshipEnds(declared.direction).anchor}EntitySchemaSlug`] === slug,
				),
			));
	return (
		manifest.entitySchemas.every(hasValidEditor) &&
		manifest.entitySchemas.every(hasValidRestriction) &&
		manifest.entitySchemas.every(hasValidEditorFields) &&
		manifest.entitySchemas.every(
			({ library, eventSchemas }) =>
				library === undefined ||
				library.entryActions.every(
					({ eventSchemaSlug }) =>
						eventSchemaSlug === null || eventSchemas.some(({ slug }) => slug === eventSchemaSlug),
				),
		) &&
		manifest.entitySchemas.every(({ eventSchemas }) => uniqueSlugs(eventSchemas)) &&
		manifest.relationshipSchemas.every(
			({ sourceEntitySchemaSlug, targetEntitySchemaSlug }) =>
				(sourceEntitySchemaSlug === null || entities.has(sourceEntitySchemaSlug)) &&
				(targetEntitySchemaSlug === null || entities.has(targetEntitySchemaSlug)),
		) &&
		manifest.signalSchemas.every(
			({ audiencePolicy }) =>
				audiencePolicy.kind === "actor" || relationships.has(audiencePolicy.relationshipSchemaSlug),
		)
	);
};
