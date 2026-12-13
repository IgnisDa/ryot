import type { Question, QuestionSource } from "@ryot-io/contract/modules/applications/questions";
import type { TrackerField } from "@ryot-io/contract/modules/applications/trackers";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	Button,
	ChipRadioGroup,
	EmptyState,
	Field,
	FieldMessage,
	SegmentedControl,
	Select,
	TextField,
} from "@ryot-io/plugin-ui-sdk";
import { type ReactNode, useState } from "react";

type Group = Question["group"];
type Compare = "equals" | "atMost" | "atLeast";

type Draft = {
	readonly group: Group;
	readonly unit: string;
	readonly source: string;
	readonly countOp: Compare;
	readonly location: string;
	readonly filterOp: Compare;
	readonly counting: boolean;
	readonly tripField: string;
	readonly countValue: string;
	readonly tripSource: string;
	readonly filterField: string;
	readonly filterValue: string;
	readonly countSource: string;
	readonly measureField: string;
	readonly aggregate: "sum" | "average";
};

const blank = (source: string): Draft => ({
	source,
	unit: "",
	location: "",
	tripField: "",
	countValue: "",
	tripSource: "",
	group: "entry",
	countSource: "",
	filterField: "",
	filterValue: "",
	counting: false,
	measureField: "",
	aggregate: "sum",
	countOp: "atLeast",
	filterOp: "equals",
});

const filterKinds = new Set<TrackerField["kind"]>([
	"text",
	"number",
	"choice",
	"rating",
	"boolean",
	"ratings",
	"multiple",
]);
const comparable = new Set<TrackerField["kind"]>(["number", "rating"]);

const active = (source: undefined | QuestionSource) =>
	source?.fields.filter((field) => !field.retired) ?? [];

const tripSources = (sources: readonly QuestionSource[], primary: string) =>
	sources.filter(
		(source) => source.key !== primary && active(source).some((field) => field.kind === "links"),
	);

const sessionSources = (sources: readonly QuestionSource[], primary: string) =>
	sources.filter((source) => source.key !== primary && source.role === "session");

type Issues = Partial<
	Record<"count" | "filter" | "tripField" | "tripSource", "count" | "number" | "required">
>;

const wholeCount = (value: string) => {
	const count = Number(value);
	return value.trim() !== "" && Number.isInteger(count) && count >= 1 && count <= 10000
		? count
		: undefined;
};

const buildQuestion = (
	draft: Draft,
	sources: readonly QuestionSource[],
): { readonly issues: Issues } | { readonly question: Question } => {
	const issues: Issues = {};
	const fields = active(sources.find((source) => source.key === draft.source));
	const field = fields.find((candidate) => candidate.id === draft.filterField);
	let filter: Question["filter"];
	if (field !== undefined) {
		if (field.kind === "ratings") {
			filter = { value: true, op: "favorite", field: field.id };
		} else if (field.kind === "boolean") {
			filter = { op: "equals", field: field.id, value: draft.filterValue !== "false" };
		} else if (comparable.has(field.kind)) {
			const value = Number(draft.filterValue);
			if (draft.filterValue.trim() === "" || !Number.isFinite(value)) {
				issues.filter = "number";
			} else {
				filter = { value, field: field.id, op: draft.filterOp };
			}
		} else if (draft.filterValue.trim() === "") {
			issues.filter = "required";
		} else {
			filter = { op: "equals", field: field.id, value: draft.filterValue.trim() };
		}
	}
	let count: Question["count"];
	const counts = draft.counting && draft.group !== "entry";
	if (counts) {
		const value = wholeCount(draft.countValue);
		if (value === undefined) {
			issues.count = "count";
		} else {
			count = { value, op: draft.countOp };
		}
	}
	let related: Question["related"];
	if (draft.group === "trip") {
		if (draft.tripSource === "") {
			issues.tripSource = "required";
		} else if (draft.tripField === "") {
			issues.tripField = "required";
		} else {
			related = { field: draft.tripField, source: draft.tripSource };
		}
	} else if (
		counts &&
		(draft.group === "week" || draft.group === "month") &&
		draft.countSource !== ""
	) {
		related = { source: draft.countSource };
	}
	if (Object.keys(issues).length > 0) {
		return { issues };
	}
	const measure = fields.some((candidate) => candidate.id === draft.measureField)
		? { unit: draft.unit.trim(), field: draft.measureField, aggregate: draft.aggregate }
		: undefined;
	const location = fields.some((candidate) => candidate.id === draft.location)
		? draft.location
		: undefined;
	return {
		question: {
			group: draft.group,
			source: draft.source,
			...(filter === undefined ? {} : { filter }),
			...(count === undefined ? {} : { count }),
			...(related === undefined ? {} : { related }),
			...(measure === undefined ? {} : { measure }),
			...(location === undefined ? {} : { location }),
		},
	};
};

const hydrate = (question: Question, sources: readonly QuestionSource[]): Draft | undefined => {
	const source = sources.find((candidate) => candidate.key === question.source);
	if (source === undefined) {
		return undefined;
	}
	const fields = active(source);
	const trips = tripSources(sources, source.key);
	const group = question.group === "trip" && trips.length === 0 ? "entry" : question.group;
	const draft = { ...blank(source.key), group };
	const filterField = fields.find(
		(field) => field.id === question.filter?.field && filterKinds.has(field.kind),
	);
	const filter =
		filterField === undefined || question.filter === undefined
			? {}
			: {
					filterField: filterField.id,
					filterOp:
						comparable.has(filterField.kind) && question.filter.op !== "favorite"
							? question.filter.op
							: draft.filterOp,
					filterValue:
						filterField.kind === "ratings" ||
						((filterField.kind === "choice" || filterField.kind === "multiple") &&
							!filterField.options.some(
								(option) => !option.retired && option.id === question.filter?.value,
							))
							? ""
							: String(question.filter.value),
				};
	const count =
		question.count === undefined || group === "entry"
			? {}
			: { counting: true, countOp: question.count.op, countValue: String(question.count.value) };
	const tripSource = trips.find((candidate) => candidate.key === question.related?.source);
	const links = active(tripSource).filter((field) => field.kind === "links");
	const tripField =
		links.find((field) => field.id === question.related?.field) ??
		(links.length === 1 ? links[0] : undefined);
	const related =
		group === "trip"
			? { tripField: tripField?.id ?? "", tripSource: tripSource?.key ?? "" }
			: {
					countSource:
						(group === "week" || group === "month") &&
						question.count !== undefined &&
						sessionSources(sources, source.key).some(
							(candidate) => candidate.key === question.related?.source,
						)
							? (question.related?.source ?? "")
							: "",
				};
	const measure = fields.some(
		(field) => field.kind === "number" && field.id === question.measure?.field,
	)
		? {
				unit: question.measure?.unit ?? "",
				measureField: question.measure?.field ?? "",
				aggregate: question.measure?.aggregate ?? draft.aggregate,
			}
		: {};
	const location = fields.some(
		(field) => field.kind === "location" && field.id === question.location,
	)
		? { location: question.location ?? "" }
		: {};
	return { ...draft, ...filter, ...count, ...related, ...measure, ...location };
};

const compare = (value: Compare, label: Text) => ({ label, value, content: label });

export function QuestionBuilder(props: {
	readonly initial: Question | undefined;
	readonly sources: readonly QuestionSource[];
	readonly onRun: (question: Question) => void;
	readonly onDraftChange: (question: Question | undefined) => void;
}) {
	const t = useT();
	const [draft, setDraftState] = useState<Draft>(
		() =>
			(props.initial === undefined ? undefined : hydrate(props.initial, props.sources)) ??
			blank(props.sources[0]?.key ?? ""),
	);
	const [showErrors, setShowErrors] = useState(false);
	const source = props.sources.find((candidate) => candidate.key === draft.source);
	if (props.sources.length === 0 || source === undefined) {
		return <EmptyState title={t(kernelMessage("client.question-builder.empty"))} />;
	}
	const setDraft = (next: Draft) => {
		setDraftState(next);
		const built = buildQuestion(next, props.sources);
		props.onDraftChange("question" in built ? built.question : undefined);
	};
	const update = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
	const fields = active(source);
	const name = (value: QuestionSource) => formatDisplayText(t, value.name);
	const trips = tripSources(props.sources, source.key);
	const sessions = sessionSources(props.sources, source.key);
	const filterField = fields.find((field) => field.id === draft.filterField);
	const tripSource = trips.find((candidate) => candidate.key === draft.tripSource);
	const result = buildQuestion(draft, props.sources);
	const issues = showErrors && "issues" in result ? result.issues : {};
	const issueText = {
		number: t(kernelMessage("client.question-builder.error.number")),
		required: t(kernelMessage("client.question-builder.error.required")),
		count: t(kernelMessage("client.question-builder.error.count", { minimum: 1, maximum: 10000 })),
	};
	const issue = (key: keyof Issues) => {
		const kind = issues[key];
		return kind === undefined ? undefined : issueText[kind];
	};
	const compareOptions = [
		compare("equals", t(kernelMessage("client.question-builder.compare.equals"))),
		compare("atLeast", t(kernelMessage("client.question-builder.compare.at-least"))),
		compare("atMost", t(kernelMessage("client.question-builder.compare.at-most"))),
	];
	const groups: readonly { readonly label: Text; readonly value: Group }[] = [
		{ value: "entry", label: t(kernelMessage("client.question-builder.group.entry")) },
		{ value: "item", label: t(kernelMessage("client.question-builder.group.item")) },
		{ value: "week", label: t(kernelMessage("client.question-builder.group.week")) },
		{ value: "month", label: t(kernelMessage("client.question-builder.group.month")) },
		...(trips.length === 0
			? []
			: [
					{ value: "trip" as const, label: t(kernelMessage("client.question-builder.group.trip")) },
				]),
	];
	const filterValue = () => {
		if (filterField === undefined || filterField.kind === "ratings") {
			return null;
		}
		const label = t(kernelMessage("client.question-builder.filter.value"));
		if (filterField.kind === "boolean") {
			return (
				<SegmentedControl
					fill
					label={label}
					onChange={(answer) => update({ filterValue: answer })}
					value={draft.filterValue === "false" ? "false" : "true"}
					options={[
						{
							value: "true",
							label: t(kernelMessage("client.question-builder.yes")),
							content: t(kernelMessage("client.question-builder.yes")),
						},
						{
							value: "false",
							label: t(kernelMessage("client.question-builder.no")),
							content: t(kernelMessage("client.question-builder.no")),
						},
					]}
				/>
			);
		}
		if (filterField.kind === "choice" || filterField.kind === "multiple") {
			return (
				<Field label={label} error={issue("filter")}>
					{(control) => (
						<Select
							label={label}
							id={control.id}
							value={draft.filterValue}
							aria-describedby={control["aria-describedby"]}
							onChange={(answer) => update({ filterValue: answer })}
							choices={filterField.options
								.filter((option) => !option.retired)
								.map((option) => ({ value: option.id, label: Text(option.name) }))}
						/>
					)}
				</Field>
			);
		}
		const numeric = comparable.has(filterField.kind);
		return (
			<div className="grid gap-3">
				{numeric ? (
					<SegmentedControl
						fill
						value={draft.filterOp}
						options={compareOptions}
						onChange={(filterOp) => update({ filterOp })}
						label={t(kernelMessage("client.question-builder.compare"))}
					/>
				) : null}
				<Field label={label} error={issue("filter")}>
					{(control) => (
						<TextField
							{...control}
							value={draft.filterValue}
							inputMode={numeric ? "decimal" : "text"}
							onChange={(event) => update({ filterValue: event.target.value })}
						/>
					)}
				</Field>
			</div>
		);
	};
	const numberFields = fields.filter((field) => field.kind === "number");
	const locationFields = fields.filter((field) => field.kind === "location");
	const linkFields = (tripSource === undefined ? [] : active(tripSource)).filter(
		(field) => field.kind === "links",
	);
	return (
		<form
			noValidate
			className="grid gap-5"
			onSubmit={(event) => {
				event.preventDefault();
				if ("question" in result) {
					props.onRun(result.question);
				} else {
					setShowErrors(true);
				}
			}}
		>
			<Field label={t(kernelMessage("client.question-builder.source"))}>
				{(control) => (
					<Select
						id={control.id}
						value={draft.source}
						onChange={(key) => setDraft(blank(key))}
						aria-describedby={control["aria-describedby"]}
						label={t(kernelMessage("client.question-builder.source"))}
						choices={props.sources.map((candidate) => ({
							value: candidate.key,
							label: name(candidate),
						}))}
					/>
				)}
			</Field>
			<Choices label={t(kernelMessage("client.question-builder.group"))}>
				<ChipRadioGroup
					overflow="wrap"
					options={groups}
					value={draft.group}
					label={t(kernelMessage("client.question-builder.group"))}
					onChange={(group) => update({ group, tripField: "", tripSource: "", countSource: "" })}
				/>
			</Choices>
			{draft.group === "trip" ? (
				<div className="grid gap-3 sm:grid-cols-2">
					<Field
						error={issue("tripSource")}
						label={t(kernelMessage("client.question-builder.trip.source"))}
					>
						{(control) => (
							<Select
								id={control.id}
								value={draft.tripSource}
								aria-describedby={control["aria-describedby"]}
								label={t(kernelMessage("client.question-builder.trip.source"))}
								choices={trips.map((candidate) => ({
									value: candidate.key,
									label: name(candidate),
								}))}
								onChange={(key) => {
									const links = active(trips.find((candidate) => candidate.key === key)).filter(
										(field) => field.kind === "links",
									);
									update({
										tripSource: key,
										tripField: links.length === 1 ? (links[0]?.id ?? "") : "",
									});
								}}
							/>
						)}
					</Field>
					{linkFields.length > 1 ? (
						<Field
							error={issue("tripField")}
							label={t(kernelMessage("client.question-builder.trip.field"))}
						>
							{(control) => (
								<Select
									id={control.id}
									value={draft.tripField}
									aria-describedby={control["aria-describedby"]}
									onChange={(tripField) => update({ tripField })}
									label={t(kernelMessage("client.question-builder.trip.field"))}
									choices={linkFields.map((field) => ({
										value: field.id,
										label: Text(field.name),
									}))}
								/>
							)}
						</Field>
					) : null}
				</div>
			) : null}
			<div className="grid gap-3">
				<Field optional label={t(kernelMessage("client.question-builder.filter"))}>
					{(control) => (
						<Select
							id={control.id}
							value={draft.filterField}
							aria-describedby={control["aria-describedby"]}
							label={t(kernelMessage("client.question-builder.filter"))}
							onChange={(chosen) =>
								update({ filterValue: "", filterOp: "equals", filterField: chosen })
							}
							choices={[
								{ value: "", label: t(kernelMessage("client.question-builder.filter.none")) },
								...fields
									.filter((field) => filterKinds.has(field.kind))
									.map((field) => ({
										value: field.id,
										label: Text(field.name),
										hint:
											field.kind === "ratings"
												? t(kernelMessage("client.question-builder.filter.favorite"))
												: undefined,
									})),
							]}
						/>
					)}
				</Field>
				{filterValue()}
			</div>
			{draft.group === "entry" ? null : (
				<div className="grid gap-3">
					<Choices label={t(kernelMessage("client.question-builder.count"))}>
						<SegmentedControl
							fill
							value={draft.counting ? "some" : "any"}
							label={t(kernelMessage("client.question-builder.count"))}
							onChange={(value) => update({ counting: value === "some" })}
							options={[
								{
									value: "any",
									label: t(kernelMessage("client.question-builder.count.any")),
									content: t(kernelMessage("client.question-builder.count.any")),
								},
								{
									value: "some",
									label: t(kernelMessage("client.question-builder.count.some")),
									content: t(kernelMessage("client.question-builder.count.some")),
								},
							]}
						/>
					</Choices>
					{draft.counting ? (
						<>
							{(draft.group === "week" || draft.group === "month") && sessions.length > 0 ? (
								<Field label={t(kernelMessage("client.question-builder.count.of"))}>
									{(control) => (
										<Select
											id={control.id}
											value={draft.countSource}
											aria-describedby={control["aria-describedby"]}
											onChange={(countSource) => update({ countSource })}
											label={t(kernelMessage("client.question-builder.count.of"))}
											choices={[
												{ value: "", label: name(source) },
												...sessions.map((candidate) => ({
													value: candidate.key,
													label: name(candidate),
												})),
											]}
										/>
									)}
								</Field>
							) : null}
							<div className="grid grid-cols-[minmax(0,1fr)_6rem] items-end gap-3">
								<SegmentedControl
									fill
									value={draft.countOp}
									onChange={(countOp) => update({ countOp })}
									label={t(kernelMessage("client.question-builder.compare"))}
									options={compareOptions.map((option) =>
										Object.assign(option, { content: option.label }),
									)}
								/>
								<Field label={t(kernelMessage("client.question-builder.count.times"))}>
									{(control) => (
										<TextField
											{...control}
											inputMode="numeric"
											value={draft.countValue}
											onChange={(event) => update({ countValue: event.target.value })}
										/>
									)}
								</Field>
							</div>
							{issue("count") === undefined ? null : <FieldMessage>{issue("count")}</FieldMessage>}
							{filterField === undefined ? null : (
								<p className="text-label text-text-muted">
									{t(kernelMessage("client.question-builder.count.hint"))}
								</p>
							)}
						</>
					) : null}
				</div>
			)}
			{numberFields.length === 0 ? null : (
				<div className="grid gap-3">
					<Field optional label={t(kernelMessage("client.question-builder.measure"))}>
						{(control) => (
							<Select
								id={control.id}
								value={draft.measureField}
								aria-describedby={control["aria-describedby"]}
								onChange={(measureField) => update({ measureField })}
								label={t(kernelMessage("client.question-builder.measure"))}
								choices={[
									{ value: "", label: t(kernelMessage("client.question-builder.measure.none")) },
									...numberFields.map((field) => ({ value: field.id, label: Text(field.name) })),
								]}
							/>
						)}
					</Field>
					{draft.measureField === "" ? null : (
						<div className="grid grid-cols-[minmax(0,1fr)_7rem] items-end gap-3">
							<SegmentedControl
								fill
								value={draft.aggregate}
								onChange={(aggregate) => update({ aggregate })}
								label={t(kernelMessage("client.question-builder.measure.aggregate"))}
								options={[
									{
										value: "sum",
										label: t(kernelMessage("client.question-builder.measure.sum")),
										content: t(kernelMessage("client.question-builder.measure.sum")),
									},
									{
										value: "average",
										label: t(kernelMessage("client.question-builder.measure.average")),
										content: t(kernelMessage("client.question-builder.measure.average")),
									},
								]}
							/>
							<Field optional label={t(kernelMessage("client.question-builder.measure.unit"))}>
								{(control) => (
									<TextField
										{...control}
										maxLength={24}
										value={draft.unit}
										onChange={(event) => update({ unit: event.target.value })}
									/>
								)}
							</Field>
						</div>
					)}
				</div>
			)}
			{locationFields.length === 0 ? null : (
				<Field optional label={t(kernelMessage("client.question-builder.location"))}>
					{(control) => (
						<Select
							id={control.id}
							value={draft.location}
							onChange={(location) => update({ location })}
							aria-describedby={control["aria-describedby"]}
							label={t(kernelMessage("client.question-builder.location"))}
							choices={[
								{ value: "", label: t(kernelMessage("client.question-builder.location.none")) },
								...locationFields.map((field) => ({ value: field.id, label: Text(field.name) })),
							]}
						/>
					)}
				</Field>
			)}
			<Button type="submit" className="w-full sm:w-auto sm:justify-self-start">
				{t(kernelMessage("client.question-builder.run"))}
			</Button>
		</form>
	);
}

function Choices(props: { readonly label: Text; readonly children: ReactNode }) {
	return (
		<div className="grid min-w-0 content-start gap-1.5">
			<p aria-hidden="true" className="text-label font-medium text-text">
				{props.label}
			</p>
			{props.children}
		</div>
	);
}
