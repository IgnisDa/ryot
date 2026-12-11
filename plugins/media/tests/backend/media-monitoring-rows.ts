export const monitoringTarget = (entityId: string, monitoringLibraryId: null | string = null) => ({
	entityId,
	entitySchemaSlug: "movie",
	externalId: `external-${entityId}`,
	providerId: `provider-${entityId}`,
	monitoringLibraries: {
		pageInfo: { limit: 1, hasMore: false },
		items: monitoringLibraryId ? [{ libraryEntityId: monitoringLibraryId }] : [],
	},
});

export const monitoringRows = (items: unknown[]) => ({
	data: {
		targets: { items, type: "rows", pageInfo: { limit: 50, hasMore: false, nextCursor: null } },
	},
});
