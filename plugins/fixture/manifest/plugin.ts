import {
	definePlugin,
	integerField,
	managedAssetItemSchema,
	numberField,
	publishingFields,
	stringArrayField,
	stringField,
} from "@ryot-io/plugin-kit/manifest";
import { castNumber, column, jsonPath, table } from "@ryot-io/plugin-kit/ryotql";

import { movePresentationSource, pokemonPresentationSource } from "../shared/entity-presentations";
import { catalogMessage } from "../shared/messages.generated";
import { PLUGIN_PACKAGE_ID } from "../shared/plugin-identity";
import { allFieldControlsSchema } from "./all-field-controls";
import { fixtureCalendarSources } from "./calendar-sources";
import { fixtureSavedViews } from "./saved-views";

const library = {
	entryActions: [],
	librarySchemaSlug: "fixture-library",
	relationshipSlug: "in-fixture-library",
};
export const fixturePlugin = definePlugin({
	crons: [],
	signalSchemas: [],
	userBootstrap: [],
	httpRateLimits: [],
	relationshipSchemas: [],
	savedViews: fixtureSavedViews,
	httpOrigins: ["https://pokeapi.co"],
	calendarSources: fixtureCalendarSources,
	configSchema: { fields: {}, unknownKeys: "strict" },
	metadata: {
		icon: "puzzle",
		version: "1.0.0",
		packageId: PLUGIN_PACKAGE_ID,
		name: catalogMessage("plugin.name"),
		description: catalogMessage("plugin.description"),
	},
	client: {
		homeView: null,
		capabilities: ["haptics"],
		notFoundPage: "fixture-not-found",
		entities: {
			"all-field-controls": { createRoute: "/all-field-controls/new" },
			move: {
				listPresentation: "move-row",
				gridPresentation: "move-card",
				presentation: {
					owner: movePresentationSource().fields,
					entity: movePresentationSource().fields,
				},
			},
			pokemon: {
				detailPage: "pokemon-detail",
				listPresentation: "pokemon-row",
				gridPresentation: "pokemon-card",
				presentation: {
					owner: pokemonPresentationSource().fields,
					...publishingFields(pokemonPresentationSource(), { image: "presentationArtwork" }),
				},
			},
		},
		exports: {
			"move-row": {
				kind: "presentation",
				entry: "client/entries/move-row.ts",
				automaticEntityPresentations: false,
			},
			"move-card": {
				kind: "presentation",
				automaticEntityPresentations: false,
				entry: "client/entries/move-card.ts",
			},
			"pokemon-row": {
				kind: "presentation",
				automaticEntityPresentations: false,
				entry: "client/entries/pokemon-row.ts",
			},
			"pokemon-types": {
				kind: "component",
				automaticEntityPresentations: false,
				entry: "client/entries/pokemon-types.tsx",
			},
			"pokemon-card": {
				kind: "presentation",
				automaticEntityPresentations: false,
				entry: "client/entries/pokemon-card.ts",
			},
			"pokemon-picker": {
				kind: "component",
				automaticEntityPresentations: false,
				entry: "client/entries/pokemon-picker.tsx",
			},
			"fixture-not-found": {
				kind: "page",
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
				entry: "client/entries/not-found.tsx",
			},
			"pokemon-detail": {
				kind: "page",
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
				entry: "client/entries/pokemon-detail.tsx",
			},
			"fixture-home": {
				kind: "page",
				routes: ["/"],
				settingsSchema: { fields: {} },
				entry: "client/entries/home.tsx",
				automaticEntityPresentations: false,
			},
			"fixture-details": {
				kind: "page",
				routes: ["/details/$itemId"],
				settingsSchema: { fields: {} },
				entry: "client/entries/details.tsx",
				automaticEntityPresentations: false,
			},
			"fixture-full-bleed": {
				kind: "page",
				routes: ["/full-bleed"],
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
				entry: "client/entries/full-bleed.tsx",
			},
			"all-field-controls-create": {
				kind: "page",
				settingsSchema: { fields: {} },
				routes: ["/all-field-controls/new"],
				automaticEntityPresentations: false,
				entry: "client/entries/all-field-controls-create.tsx",
			},
		},
	},
	entitySchemas: [
		{
			library,
			slug: "pokemon",
			icon: "sparkles",
			eventSchemas: [],
			name: catalogMessage("entity-schema.pokemon.name"),
			browse: {
				fields: [
					{
						key: "height",
						kind: "value",
						type: "number",
						label: catalogMessage("property.height"),
						sharing: { about: "item", included: true },
						expression: castNumber(
							jsonPath(column(table("entity", "subject"), "properties"), "height"),
						),
					},
				],
			},
			propertiesSchema: {
				fields: {
					types: stringArrayField(
						catalogMessage("property.types"),
						"Elemental types of this Pokémon",
					),
					sourceUrl: stringField(
						catalogMessage("property.source-url"),
						"Link to the PokeAPI resource",
					),
					height: integerField(
						catalogMessage("property.height"),
						"Height of this Pokémon in decimetres",
					),
					weight: integerField(
						catalogMessage("property.weight"),
						"Weight of this Pokémon in hectograms",
					),
					pokedexNumber: integerField(
						catalogMessage("property.pokedex-number"),
						"National Pokédex number",
					),
					abilities: stringArrayField(
						catalogMessage("property.abilities"),
						"Abilities this Pokémon can have",
					),
					baseExperience: integerField(
						catalogMessage("property.base-experience"),
						"Base experience gained for defeating this Pokémon",
					),
					images: {
						type: "array",
						items: managedAssetItemSchema,
						label: catalogMessage("property.images"),
						description: "Official artwork for this Pokémon",
					},
				},
			},
		},
		{
			library,
			icon: "zap",
			slug: "move",
			eventSchemas: [],
			name: catalogMessage("entity-schema.move.name"),
			propertiesSchema: {
				fields: {
					power: integerField(catalogMessage("property.power"), "Base power of this move"),
					target: stringField(catalogMessage("property.target"), "What this move targets"),
					pp: integerField(catalogMessage("property.pp"), "Base power points of this move"),
					type: stringField(catalogMessage("property.type"), "Elemental type of this move"),
					effect: stringField(
						catalogMessage("property.effect"),
						"Short English effect description",
					),
					sourceUrl: stringField(
						catalogMessage("property.source-url"),
						"Link to the PokeAPI resource",
					),
					accuracy: integerField(
						catalogMessage("property.accuracy"),
						"Accuracy percentage of this move",
					),
					priority: integerField(
						catalogMessage("property.priority"),
						"Turn priority bracket of this move",
					),
					generation: stringField(
						catalogMessage("property.generation"),
						"Generation this move was introduced in",
					),
					damageClass: stringField(
						catalogMessage("property.damage-class"),
						"Physical, special, or status damage class",
					),
				},
			},
		},
		{ ...allFieldControlsSchema, library },
		{
			library,
			icon: "globe",
			slug: "web-page",
			name: catalogMessage("entity-schema.web-page.name"),
			propertiesSchema: {
				fields: {
					address: stringField(catalogMessage("property.address"), "Address of this web page"),
				},
			},
			eventSchemas: [
				{
					slug: "observed",
					name: catalogMessage("event-schema.web-page.observed.name"),
					propertiesSchema: {
						fields: {
							interval: stringField(
								catalogMessage("property.interval"),
								"Stretch of time this observation belongs to",
							),
							seconds: numberField(
								catalogMessage("property.seconds"),
								"Playback position, or active time of a visit, in seconds",
							),
						},
					},
				},
			],
		},
	],
});

export default fixturePlugin;
