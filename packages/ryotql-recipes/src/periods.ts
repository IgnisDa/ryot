import type { ReportingPeriod } from "@ryot-io/contract/modules/analytics/reporting";
import type { ScalarExpression } from "@ryot-io/contract/modules/ryotql/authored";
import { and, castDate, gte, literal, lt } from "@ryot-io/ryotql";

export const withinPeriod = (
	at: ScalarExpression,
	period: null | Pick<ReportingPeriod, "endAt" | "startAt">,
) =>
	period === null
		? and()
		: and(gte(at, castDate(literal(period.startAt))), lt(at, castDate(literal(period.endAt))));
