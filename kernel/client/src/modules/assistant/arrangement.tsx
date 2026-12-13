import type { ApprovalTarget } from "@ryot-io/contract/schema/approval";
import { kernelCapabilityId } from "@ryot-io/contract/schema/capability";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Option, Schema } from "effect";
import { type ReactNode, useId } from "react";

const Names = Schema.Array(Schema.String);

const decodeProposal = Schema.decodeUnknownOption(
	Schema.Struct({
		proposal: Schema.Struct({ after: Names, added: Names, before: Names, removed: Names }),
	}),
);

const arrangementCapabilities = new Map([
	[kernelCapabilityId("application.apply"), "apply"],
	[kernelCapabilityId("application.undo"), "undo"],
] as const);

const kept = (names: readonly string[], other: readonly string[]) =>
	names.filter((name) => other.includes(name));

export type ArrangementProposal = {
	readonly undo: boolean;
	readonly reordered: boolean;
	readonly after: readonly string[];
	readonly added: readonly string[];
	readonly removed: readonly string[];
};

export const arrangementApproval = (
	target: ApprovalTarget,
	input: unknown,
): null | "unreadable" | ArrangementProposal => {
	if (target.kind !== "capability" || target.capability.source.kind !== "kernel") {
		return null;
	}
	const kind = arrangementCapabilities.get(target.capability.id);
	if (kind === undefined) {
		return null;
	}
	return Option.match(decodeProposal(input), {
		onNone: () => "unreadable" as const,
		onSome: ({ proposal }) => {
			const before = kept(proposal.before, proposal.after);
			const after = kept(proposal.after, proposal.before);
			return {
				after: proposal.after,
				added: proposal.added,
				undo: kind === "undo",
				removed: proposal.removed,
				reordered: before.some((name, index) => after[index] !== name),
			};
		},
	});
};

export function ArrangementChange(props: { readonly proposal: ArrangementProposal }) {
	const t = useT();
	const formatters = useFormatters();
	const { proposal } = props;
	const position = formatters.number();
	const afterId = useId();
	return (
		<div className="grid min-w-0 gap-3">
			{proposal.undo ? (
				<p className="text-label text-text-muted">
					{t(kernelMessage("client.assistant.arrangement.undo"))}
				</p>
			) : null}
			{proposal.added.length > 0 || proposal.removed.length > 0 || proposal.reordered ? (
				<dl className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-4 gap-y-2">
					<ChangeRow
						names={proposal.added}
						label={t(kernelMessage("client.assistant.arrangement.adds"))}
						marker={<AppIcon size="xs" name="plus" className="text-success" />}
					/>
					<ChangeRow
						names={proposal.removed}
						label={t(kernelMessage("client.assistant.arrangement.removes"))}
						marker={<AppIcon size="xs" name="minus" className="text-text-subtle" />}
					/>
					{proposal.reordered ? (
						<>
							<dt className="flex min-h-6 items-center text-label text-text-muted">
								{t(kernelMessage("client.assistant.arrangement.order"))}
							</dt>
							<dd className="flex min-h-6 items-center gap-1.5 text-label text-text">
								<AppIcon size="xs" name="arrow-up-down" className="text-text-subtle" />
								{t(kernelMessage("client.assistant.arrangement.rearranged"))}
							</dd>
						</>
					) : null}
				</dl>
			) : null}
			<section aria-labelledby={afterId} className="grid gap-1.5 border-t border-border pt-3">
				<h4 id={afterId} className="text-label font-semibold text-text-muted">
					{t(kernelMessage("client.assistant.arrangement.after"))}
				</h4>
				{proposal.after.length === 0 ? (
					<p className="text-label text-text-subtle">
						{t(kernelMessage("client.assistant.arrangement.nothing-left"))}
					</p>
				) : (
					<ol className="grid min-w-0 gap-1">
						{proposal.after.map((name, index) => (
							<li key={name} className="flex min-w-0 items-baseline gap-2.5 text-label">
								<span
									aria-hidden="true"
									className="w-4 shrink-0 text-end text-micro text-text-subtle tabular-nums"
								>
									{position.format(index + 1)}
								</span>
								<span className="min-w-0 wrap-break-word text-text">
									{name}
									{proposal.added.includes(name) ? (
										<>
											{" "}
											<span className="ms-1 inline-flex align-middle text-success">
												<AppIcon size="xs" name="plus" />
												<span className="sr-only">
													{t(kernelMessage("client.assistant.arrangement.added"))}
												</span>
											</span>
										</>
									) : null}
								</span>
							</li>
						))}
					</ol>
				)}
			</section>
			<p className="flex items-center gap-2 text-micro text-text-subtle">
				<AppIcon size="xs" name="history" />
				{t(kernelMessage("client.assistant.arrangement.unaffected"))}
			</p>
		</div>
	);
}

function ChangeRow(props: {
	readonly label: string;
	readonly marker: ReactNode;
	readonly names: readonly string[];
}) {
	if (props.names.length === 0) {
		return null;
	}
	return (
		<>
			<dt className="flex min-h-6 items-center text-label text-text-muted">{props.label}</dt>
			<dd className="min-w-0">
				<ul className="flex flex-wrap gap-1.5">
					{props.names.map((name) => (
						<li
							key={name}
							className="flex min-h-6 max-w-full items-center gap-1 rounded-pill bg-surface-2 py-0.5 ps-1.5 pe-2.5 text-label text-text"
						>
							<span aria-hidden="true" className="flex shrink-0">
								{props.marker}
							</span>
							<span className="min-w-0 wrap-break-word">{name}</span>
						</li>
					))}
				</ul>
			</dd>
		</>
	);
}
