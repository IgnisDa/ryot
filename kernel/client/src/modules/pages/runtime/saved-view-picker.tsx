import { sameDeclaration } from "@ryot-io/contract/modules/plugins/references";
import type {
	PickEntityOutcome,
	PickEntityRequest,
	PluginPageSearchUpdate,
} from "@ryot-io/plugin-client-contract";
import {
	type ParsedLocation,
	useNavigate,
	useRouteContext,
	useRouter,
} from "@tanstack/react-router";
import { Effect } from "effect";
import { useEffect, useEffectEvent, useRef } from "react";

import { AuthenticatedApi, bindAuthenticatedGroup } from "#/api/authenticated";
import { pagePreferenceChange, preferredPageSearch } from "#/modules/applications/page-preference";
import { historyEntry } from "#/modules/navigation/history-entry";
import { useStepBack } from "#/modules/navigation/step-back";
import {
	type SavedViewDocument,
	validateSavedViewSearch,
} from "#/modules/pages/preparation/saved-view";
import { usePluginCatalog } from "#/modules/plugins/catalog/provider";
import { LibraryAdd, useLibraryDestinations } from "#/modules/provider-add/library";
import { useHostScreenSession } from "#/modules/ui/host-screen-session";

import { navigatePageSearch } from "./page-search";
import { awaitsDataConsent } from "./plugin-permissions";

export function useSavedViewPicker(
	loaded: undefined | SavedViewDocument,
	location: ParsedLocation,
) {
	const search = validateSavedViewSearch(location.search);
	const { q, add } = search;
	const router = useRouter();
	const stepBack = useStepBack();
	const navigate = useNavigate();
	const { scope, runtime } = useRouteContext({ from: "/_authenticated" });
	const entryKey = historyEntry(location.state).key;
	const pushedAdd = useRef<string>(undefined);
	const subject = loaded?.savedView.entityBrowser?.subject.schemas[0];
	const library = loaded?.prepared.context.view?.library;
	const schema =
		subject?.owner.kind === "plugin" &&
		loaded?.savedView.entityBrowser?.subject.schemas.length === 1
			? { slug: subject.slug, owner: subject.owner }
			: undefined;
	const { catalog } = usePluginCatalog();
	const addOpen =
		add === true &&
		schema !== undefined &&
		library !== undefined &&
		loaded !== undefined &&
		!awaitsDataConsent(loaded.prepared.identity, catalog);

	const destinations = useLibraryDestinations(addOpen);
	const navigateAddSearch = (update: Record<string, null | string>, replace: boolean) =>
		navigatePageSearch(navigate, { update, replace, location, entryKey });
	const applyPreference = useEffectEvent((current: typeof loaded) => {
		const update =
			current === undefined || current.savedView.entityBrowser === null
				? null
				: preferredPageSearch(
						current.savedView.preference,
						current.savedView.entityBrowser.layouts,
						search,
					);
		const { location: entry } = router.state;
		if (update !== null && entry.href === location.href) {
			navigatePageSearch(navigate, {
				update,
				replace: true,
				location: entry,
				entryKey: historyEntry(entry.state).key,
			});
		}
	});
	const rememberControls = (update: PluginPageSearchUpdate) => {
		const { preference, entityBrowser } = loaded?.savedView ?? {};
		if (!preference || !entityBrowser) {
			return;
		}
		const change = pagePreferenceChange(update, entityBrowser.layouts, search);
		if (change === null) {
			return;
		}
		runtime.runFork(
			Effect.flatMap(AuthenticatedApi, (api) =>
				bindAuthenticatedGroup(api, "applications")(scope, (group) =>
					group.updatePagePreference({ payload: { key: preference.key, ...change } }),
				),
			).pipe(Effect.ignore),
		);
	};
	const leaveAdd = () => navigateAddSearch({ q: null, add: null }, true);
	const closeAdd = () => {
		if (pushedAdd.current === location.pathname) {
			pushedAdd.current = undefined;
			stepBack(leaveAdd);
			return;
		}
		leaveAdd();
	};
	const { open, session } = useHostScreenSession<PickEntityRequest, PickEntityOutcome>(
		{ kind: "cancelled" },
		{
			onOpen: (request) => {
				pushedAdd.current = location.pathname;
				navigateAddSearch({ add: "true", q: request.initialQuery ?? null }, false);
			},
			onDismiss: () => {
				if (
					router.state.location.pathname === location.pathname &&
					router.state.location.search.add === true
				) {
					closeAdd();
				}
			},
		},
	);
	const openAdd = (request: PickEntityRequest) =>
		schema === undefined ||
		library === undefined ||
		request.library === undefined ||
		!sameDeclaration(request.schema, schema)
			? Effect.succeed<PickEntityOutcome>({ kind: "cancelled" })
			: open(request);

	useEffect(() => {
		if (!addOpen) {
			pushedAdd.current = undefined;
		}
	}, [addOpen]);
	useEffect(() => applyPreference(loaded), [loaded]);
	const identity = loaded?.prepared.identity;
	const viewKey = identity && "savedViewId" in identity ? identity.savedViewId : location.pathname;
	const screen = addOpen ? (
		<LibraryAdd
			initialQuery={q}
			onBack={closeAdd}
			initialSchema={schema}
			initialLibrary={library}
			key={`${viewKey}:${entryKey}`}
			destinations={destinations.data ?? []}
			onOpen={(href) => {
				session?.complete({ kind: "create-requested" });
				void navigate({ href, replace: true });
			}}
			onClose={() => {
				if (session) {
					session.complete({ kind: "cancelled" });
				} else {
					closeAdd();
				}
			}}
		/>
	) : null;
	return { screen, addOpen, open: openAdd, rememberControls };
}
