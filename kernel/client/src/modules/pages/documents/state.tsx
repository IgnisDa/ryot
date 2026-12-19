import type { PreparedClientPage } from "@ryot-io/contract/modules/pages/schemas";
import type { Text } from "@ryot-io/i18n/text";
import type {
	AddToCollectionOutcome,
	AddToCollectionRequest,
	ChangeCollectionMembersOutcome,
	ChangeCollectionMembersRequest,
	EditCollectionOutcome,
	EditCollectionRequest,
	ManageCollectionReviewsOutcome,
	ManageCollectionReviewsRequest,
	ManageRemindersOutcome,
	ManageRemindersRequest,
	PickEntityOutcome,
	PluginBridgePickEntityScreen,
	PluginPageSearchUpdate,
	ReportEntityOutcome,
	ReportEntityRequest,
	ShareOutcome,
	ShareRequest,
} from "@ryot-io/plugin-client-contract";
import { Effect } from "effect";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";

import type { PreviewCapture } from "#/modules/pages/capture/service";

export type ClientPageDocument = {
	readonly title: Text;
	readonly inert?: boolean;
	readonly prepared: PreparedClientPage;
	readonly onPageSearch?: (update: PluginPageSearchUpdate) => void;
	readonly onCaptureReady?: (capture: undefined | PreviewCapture) => void;
	readonly onShare?: (request: ShareRequest) => Effect.Effect<ShareOutcome>;
	readonly onReportEntity?: (request: ReportEntityRequest) => Effect.Effect<ReportEntityOutcome>;
	readonly onPickEntity?: (
		request: PluginBridgePickEntityScreen,
	) => Effect.Effect<PickEntityOutcome>;
	readonly onEditCollection?: (
		request: EditCollectionRequest,
	) => Effect.Effect<EditCollectionOutcome>;
	readonly onAddToCollection?: (
		request: AddToCollectionRequest,
	) => Effect.Effect<AddToCollectionOutcome>;
	readonly onManageReminders?: (
		request: ManageRemindersRequest,
	) => Effect.Effect<ManageRemindersOutcome>;
	readonly onManageCollectionReviews?: (
		request: ManageCollectionReviewsRequest,
	) => Effect.Effect<ManageCollectionReviewsOutcome>;
	readonly onChangeCollectionMembers?: (
		request: ChangeCollectionMembersRequest,
	) => Effect.Effect<ChangeCollectionMembersOutcome>;
};

const cancelled = Effect.succeed({ kind: "cancelled" as const });

type ClientPageDocumentState = {
	readonly clear: () => void;
	readonly document: null | ClientPageDocument;
	readonly publish: (document: ClientPageDocument) => void;
};

const ClientPageDocumentContext = createContext<undefined | ClientPageDocumentState>(undefined);

const useDocumentState = () => {
	const state = useContext(ClientPageDocumentContext);
	if (state === undefined) {
		throw new Error("Client page documents require ClientPageDocumentProvider");
	}
	return state;
};

export function useClearClientPageDocument() {
	const { clear } = useDocumentState();
	useLayoutEffect(() => clear(), [clear]);
}

export function ClientPageDocumentProvider(props: { readonly children: ReactNode }) {
	const [document, setDocument] = useState<null | ClientPageDocument>(null);
	const clear = useCallback(() => setDocument(null), []);
	const state = useMemo<ClientPageDocumentState>(
		() => ({ clear, document, publish: setDocument }),
		[clear, document],
	);
	return <ClientPageDocumentContext value={state}>{props.children}</ClientPageDocumentContext>;
}

export function useClientPageDocument(document: ClientPageDocument) {
	const { publish } = useDocumentState();
	const latest = useRef(document);
	useLayoutEffect(() => {
		latest.current = document;
	});
	const published = useMemo<ClientPageDocument>(
		() => ({
			title: document.title,
			inert: document.inert,
			prepared: document.prepared,
			onCaptureReady: document.onCaptureReady,
			onPageSearch: (update) => latest.current.onPageSearch?.(update),
			onShare: (request) => latest.current.onShare?.(request) ?? cancelled,
			onPickEntity: (request) => latest.current.onPickEntity?.(request) ?? cancelled,
			onReportEntity: (request) => latest.current.onReportEntity?.(request) ?? cancelled,
			onEditCollection: (request) => latest.current.onEditCollection?.(request) ?? cancelled,
			onAddToCollection: (request) => latest.current.onAddToCollection?.(request) ?? cancelled,
			onManageReminders: (request) => latest.current.onManageReminders?.(request) ?? cancelled,
			onManageCollectionReviews: (request) =>
				latest.current.onManageCollectionReviews?.(request) ?? cancelled,
			onChangeCollectionMembers: (request) =>
				latest.current.onChangeCollectionMembers?.(request) ?? cancelled,
		}),
		[document.inert, document.prepared, document.title, document.onCaptureReady],
	);
	useLayoutEffect(() => publish(published), [publish, published]);
}

export const usePublishedClientPageDocument = () => useDocumentState().document;

export const useHasPublishedClientPageDocument = () => useDocumentState().document !== null;
