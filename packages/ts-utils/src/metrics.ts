import { Metric } from "effect";

export const observeMetric = <Input>(
	metric: Metric.Metric<Input, unknown>,
	attributes: Metric.Metric.Attributes,
	value: Input,
) => Metric.update(Metric.withAttributes(metric, attributes), value);
