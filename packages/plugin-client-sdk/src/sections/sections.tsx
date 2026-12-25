import type { ClientSectionSlot } from "@ryot-io/contract/modules/plugins/manifest";
import type { PluginIdentityReference } from "@ryot-io/contract/modules/plugins/references";
import type { PluginId } from "@ryot-io/contract/schema/brands";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Skeleton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { Effect, Schema } from "effect";
import {
	Component,
	type ComponentType,
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useState,
} from "react";

import type { AnalyticsSectionProps } from "../analytics/sections";
import type { HomeSectionProps } from "../home/sections";
import { useRyotSchedule } from "../queries/provider";

export type LocalPluginReference = Extract<PluginIdentityReference, { readonly kind: "local" }>;

export type ClientSections = {
	readonly [Slot in ClientSectionSlot]?: readonly ClientSectionRegistration<SectionProps[Slot]>[];
};

export type ClientSectionRegistration<Props> = {
	readonly slug: string;
	readonly icon: string;
	readonly name: Message;
	readonly ownerPluginId: PluginId;
	readonly load: null | (() => Promise<ComponentType<Props>>);
};

type SectionProps = { readonly home: HomeSectionProps; readonly analytics: AnalyticsSectionProps };

class ClientSectionLoadError extends Schema.TaggedError<
	ClientSectionLoadError,
	{ readonly brand: unique symbol }
>()("ClientSectionLoadError", { cause: Schema.Unknown }) {}

const ClientSectionsContext = createContext<ClientSections>({});

export const ClientSectionsProvider = ({
	children,
	sections,
}: {
	readonly children: ReactNode;
	readonly sections: ClientSections;
}) => <ClientSectionsContext.Provider value={sections}>{children}</ClientSectionsContext.Provider>;

export const useClientSections = <Slot extends ClientSectionSlot>(slot: Slot) =>
	useContext(ClientSectionsContext)[slot] ?? [];

export const sectionReference = ({
	ownerPluginId,
}: {
	readonly ownerPluginId: PluginId;
}): LocalPluginReference => ({ kind: "local", pluginId: ownerPluginId });

class SectionBoundary extends Component<
	{ readonly retry: () => void; readonly children: ReactNode },
	{ readonly failed: boolean }
> {
	override state = { failed: false };
	static getDerivedStateFromError() {
		return { failed: true };
	}
	override render() {
		return this.state.failed ? <SectionFailure retry={this.props.retry} /> : this.props.children;
	}
}

const SectionFailure = ({ retry }: { readonly retry: () => void }) => {
	const t = useT();
	return (
		<StatusMessage
			blocked
			tone="error"
			action={{ onClick: retry, label: t(kernelMessage("common.action.try-again")) }}
		>
			{t(kernelMessage("sdk.section.failed"))}
		</StatusMessage>
	);
};

type LoadedSection<Props> =
	| { readonly state: "failed" }
	| { readonly state: "loading" }
	| { readonly state: "ready"; readonly component: ComponentType<Props> };

const SectionContent = <Props extends object>({
	props,
	retry,
	registration,
}: {
	readonly props: Props;
	readonly retry: () => void;
	readonly registration: ClientSectionRegistration<Props>;
}) => {
	const t = useT();
	const schedule = useRyotSchedule();
	const [loaded, setLoaded] = useState<LoadedSection<Props>>({ state: "loading" });
	useEffect(() => {
		const load = registration.load;
		if (load === null) {
			return undefined;
		}
		return schedule.run(
			Effect.tryPromise({
				try: load,
				catch: (cause) => new ClientSectionLoadError({ cause }),
			}).pipe(
				Effect.match({
					onFailure: () => setLoaded({ state: "failed" }),
					onSuccess: (component) => setLoaded({ component, state: "ready" }),
				}),
			),
			() => undefined,
		);
	}, [registration, schedule]);
	if (registration.load === null) {
		return (
			<StatusMessage blocked tone="pending">
				{t(kernelMessage("sdk.section.unavailable"))}
			</StatusMessage>
		);
	}
	if (loaded.state === "loading") {
		return (
			<div role="status" aria-label={t(kernelMessage("sdk.section.loading"))}>
				<Skeleton className="h-44 rounded-xl" />
			</div>
		);
	}
	if (loaded.state === "failed") {
		return <SectionFailure retry={retry} />;
	}
	const Section = loaded.component;
	return <Section {...props} />;
};

export const ClientSection = <Props extends object>({
	props,
	registration,
}: {
	readonly props: Props;
	readonly registration: ClientSectionRegistration<Props>;
}) => {
	const [attempt, setAttempt] = useState(0);
	const retry = () => setAttempt((value) => value + 1);
	return (
		<SectionBoundary key={attempt} retry={retry}>
			<SectionContent props={props} retry={retry} registration={registration} />
		</SectionBoundary>
	);
};
