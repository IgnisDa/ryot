import { describe, expect, it } from "bun:test";

import { testText } from "@ryot-io/kernel-messages/testing";
import { screen } from "@testing-library/react";

import { render } from "./i18n.test-support";
import { countUnit, durationUnit, metricDelta } from "./metric-format";
import { MetricGrid } from "./metric-tile";

const plural = (one: string, other: string) => countUnit((count) => (count === 1 ? one : other));

describe("MetricGrid", () => {
	it("pairs each formatted value with its label and change against the comparison period", () => {
		render(
			<MetricGrid
				variant="tiles"
				compact={false}
				comparisonLabel={testText("vs previous period")}
				metrics={[
					{
						value: 1771,
						key: "items",
						label: testText("Completed"),
						unit: plural("item", "items"),
						delta: metricDelta(1771, 2040),
					},
					{
						key: "time",
						value: 89239,
						atLeast: true,
						unit: durationUnit("seconds"),
						label: testText("Active time"),
						hint: "16 of 20 sessions timed",
						delta: metricDelta(89239, 89239),
					},
					{
						value: 2,
						key: "new",
						delta: metricDelta(2, 0),
						label: testText("Milestones"),
						unit: plural("milestone", "milestones"),
					},
					{ value: 1, key: "plain", label: testText("Tasks"), unit: plural("task", "tasks") },
				]}
			/>,
		);
		expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual([
			"Completed",
			"Active time",
			"Milestones",
			"Tasks",
		]);
		expect(screen.getAllByRole("definition").map((value) => value.textContent)).toEqual([
			"1,771items",
			"↓ 13%-269 items vs previous period",
			"≥24h 47m",
			"No change0s vs previous period",
			"16 of 20 sessions timed",
			"2milestones",
			"New+2 milestones vs previous period",
			"1task",
		]);
	});

	it("shows only the signed change when no comparison period is named", () => {
		render(
			<MetricGrid
				variant="plain"
				compact={false}
				metrics={[
					{
						value: 12,
						key: "items",
						delta: metricDelta(12, 10),
						label: testText("Completed"),
						unit: plural("item", "items"),
					},
				]}
			/>,
		);
		expect(screen.getAllByRole("definition").map((value) => value.textContent)).toEqual([
			"12items",
			"↑ 20%+2 items",
		]);
	});

	it("shows caller-formatted figures with their hint and marks warning figures", () => {
		render(
			<MetricGrid
				compact
				variant="tiles"
				metrics={[
					{ key: "sets", text: "3 of 5", hint: "2 exercises", label: testText("Sets") },
					{ text: "2", key: "skipped", tone: "warning", label: testText("Skipped") },
				]}
			/>,
		);
		expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual([
			"Sets",
			"Skipped",
		]);
		expect(screen.getAllByRole("definition").map((value) => value.textContent)).toEqual([
			"3 of 5",
			"2 exercises",
			"2",
		]);
		expect(screen.getByText("2", { selector: "span" }).classList.contains("text-warning")).toBe(
			true,
		);
	});
});
