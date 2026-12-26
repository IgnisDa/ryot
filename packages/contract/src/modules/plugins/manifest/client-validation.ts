import { isObjectRecord, isUnknownArray } from "@ryot-io/ts-utils/predicates";
import { Schema } from "effect";

import { AuthoredEntityBrowserSavedViewSettings } from "../../saved-views/schemas";
import { presentationDeclarationIssue } from "../presentation";
import { CLIENT_SECTION_SLOTS, COLLECTION_PAGE_ROUTE_PARAM } from "./client";
import type { AuthoredPluginManifestFields } from "./fields";
import type { PluginOperationJsonSchema } from "./scripts";

const hasValidGettingStarted = (
	manifest: Pick<
		typeof AuthoredPluginManifestFields.Type,
		"client" | "entitySchemas" | "relationshipSchemas"
	>,
) => {
	const steps = manifest.client?.gettingStarted ?? {};
	const slugs = {
		entity: manifest.entitySchemas.map(({ slug }) => slug),
		relationship: manifest.relationshipSchemas.map(({ slug }) => slug),
		event: manifest.entitySchemas.flatMap(({ eventSchemas }) =>
			eventSchemas.map(({ slug }) => slug),
		),
	};
	return Object.entries(steps).every(([slug, { opens, completedBy }]) => {
		if (!slugs[completedBy.kind].includes(completedBy.schemaSlug)) {
			return false;
		}
		if (opens.kind === "route") {
			return !opens.path.includes("$") && manifest.client?.routes?.[opens.path] !== undefined;
		}
		return opens.kind === "item"
			? opens.step !== slug && opens.step in steps
			: Object.keys(manifest.client?.trackers ?? {}).length > 0;
	});
};

export const hasValidClientManifestReferences = (
	manifest: Pick<
		typeof AuthoredPluginManifestFields.Type,
		| "client"
		| "metadata"
		| "savedViews"
		| "entitySchemas"
		| "userSettingsSchema"
		| "relationshipSchemas"
	>,
) => {
	if (!hasValidGettingStarted(manifest)) {
		return false;
	}
	const clientExports = manifest.client?.exports ?? {};
	for (const { field, exportKind } of Object.values(CLIENT_SECTION_SLOTS)) {
		for (const section of Object.values(manifest.client?.[field] ?? {})) {
			if (clientExports[section.exportName]?.kind !== exportKind) {
				return false;
			}
		}
	}
	if (manifest.client !== undefined && Object.keys(clientExports).length === 0) {
		return false;
	}
	const libraries = new Set(
		manifest.entitySchemas.filter((schema) => schema.library).map((schema) => schema.slug),
	);
	const entitySchemaSlugs = new Set(manifest.entitySchemas.map(({ slug }) => slug));
	for (const [view, tracker] of Object.entries(manifest.client?.trackers ?? {})) {
		const page = manifest.savedViews.find(({ slug }) => slug === view);
		if (
			!page ||
			(tracker.providerSearch &&
				(page.renderer.kind !== "kernel" ||
					page.renderer.name !== "entity-browser" ||
					!Schema.is(AuthoredEntityBrowserSavedViewSettings)(page.settings) ||
					page.settings.subject.schemas.length !== 1 ||
					page.settings.subject.schemas[0].owner.kind !== "self" ||
					!libraries.has(page.settings.subject.schemas[0].slug))) ||
			(tracker.capturePath !== undefined &&
				(tracker.providerSearch ||
					!tracker.capturePath.startsWith("/") ||
					tracker.capturePath.includes("$") ||
					!manifest.client?.routes?.[tracker.capturePath])) ||
			tracker.search.some((slug) => !entitySchemaSlugs.has(slug))
		) {
			return false;
		}
	}
	for (const [entitySchemaSlug, registrations] of Object.entries(manifest.client?.entities ?? {})) {
		if (
			registrations.presentation !== undefined &&
			(presentationDeclarationIssue(registrations.presentation) !== null ||
				(registrations.presentation.settings && manifest.userSettingsSchema === undefined))
		) {
			return false;
		}
		if (
			(registrations.gridPresentation !== undefined ||
				registrations.listPresentation !== undefined) &&
			registrations.presentation === undefined
		) {
			return false;
		}
		if (!entitySchemaSlugs.has(entitySchemaSlug)) {
			return false;
		}
		if (
			registrations.detailPage !== undefined &&
			clientExports[registrations.detailPage]?.kind !== "page"
		) {
			return false;
		}
		if (
			registrations.createRoute !== undefined &&
			manifest.client?.routes?.[registrations.createRoute] === undefined
		) {
			return false;
		}
		for (const exportName of [registrations.gridPresentation, registrations.listPresentation]) {
			if (exportName !== undefined && clientExports[exportName]?.kind !== "presentation") {
				return false;
			}
		}
	}
	for (const page of Object.values(manifest.client?.collectionPages ?? {})) {
		if (
			manifest.client?.routes?.[page.route] === undefined ||
			!page.route.split("/").includes(COLLECTION_PAGE_ROUTE_PARAM) ||
			!page.entitySchemaSlugs.every((slug) => entitySchemaSlugs.has(slug))
		) {
			return false;
		}
	}
	for (const exportName of [
		...Object.values(manifest.client?.routes ?? {}),
		...(manifest.client?.notFoundPage === undefined ? [] : [manifest.client.notFoundPage]),
	]) {
		if (clientExports[exportName]?.kind !== "page") {
			return false;
		}
	}
	if (
		manifest.client !== undefined &&
		manifest.client.homeView !== null &&
		!manifest.savedViews.some((view) => view.slug === manifest.client?.homeView)
	) {
		return false;
	}
	for (const view of manifest.savedViews) {
		if (
			view.renderer.kind === "plugin" &&
			clientExports[view.renderer.exportName]?.kind !== "page"
		) {
			return false;
		}
	}
	return true;
};

export const acceptsNumericAction = (input: PluginOperationJsonSchema) => {
	const variants = input["anyOf"];
	const candidates = isUnknownArray(variants) ? variants : [input];
	return candidates.some((variant) => {
		if (!isObjectRecord(variant) || variant["type"] !== "object") {
			return false;
		}
		const properties = variant["properties"];
		const required = variant["required"];
		if (!isObjectRecord(properties) || !isUnknownArray(required)) {
			return false;
		}
		const fields = ["value", "optionId", "occurredAt", "submittedAt", "submissionId"];
		return (
			required.every((key) => typeof key === "string" && fields.includes(key)) &&
			fields.every((key) => {
				const property = properties[key];
				return (
					isObjectRecord(property) && property["type"] === (key === "value" ? "number" : "string")
				);
			})
		);
	});
};
