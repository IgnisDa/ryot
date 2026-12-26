import type { BrowseSort, BrowseSortValueType } from "@ryot-io/contract/modules/filters/sort";
import type {
	OrderBy,
	Predicate,
	ScalarExpression,
} from "@ryot-io/contract/modules/ryotql/authored";
import { Result } from "effect";

import { ascending, conditional, descending, literal } from "./index";

export type CompiledSort = {
	readonly shown: ScalarExpression;
	readonly orderBy: readonly OrderBy[];
};
export type SortTarget = BrowseSort & {
	readonly key: string;
	/** How the ordering value reads; null when the value alone says nothing to a person. */
	readonly type: null | BrowseSortValueType;
	readonly branches: readonly [SortBranch, ...SortBranch[]];
};
type SortBranch = {
	readonly value: ScalarExpression;
	readonly when?: Predicate | undefined;
	/** What a row shows for the sort, when that isn't the value it is ordered by. */
	readonly shown?: undefined | ScalarExpression;
};
const branchValue = (
	branches: readonly SortBranch[],
	pick: (branch: SortBranch) => ScalarExpression,
) =>
	branches.reduceRight<ScalarExpression>(
		(otherwise, branch) =>
			branch.when === undefined ? pick(branch) : conditional(branch.when, pick(branch), otherwise),
		literal(null),
	);

const compiledSort = (
	{ branches }: SortTarget,
	direct: typeof ascending,
	entityId: ScalarExpression,
): CompiledSort => ({
	shown: branchValue(branches, ({ shown, value }) => shown ?? value),
	orderBy: [direct(branchValue(branches, ({ value }) => value)), ascending(entityId)],
});

/** Orders by a sort choice, then entity ID; rows without a value sort last. */
export const compileSort = (
	targets: readonly SortTarget[],
	choice: string,
	entityId: ScalarExpression,
): Result.Result<CompiledSort, Error> => {
	for (const target of targets) {
		if (choice === `${target.key}-asc`) {
			return Result.succeed(compiledSort(target, ascending, entityId));
		}
		if (choice === `${target.key}-desc`) {
			return Result.succeed(compiledSort(target, descending, entityId));
		}
	}
	return Result.fail(new Error(`Sort choice '${choice}' is not available`));
};
