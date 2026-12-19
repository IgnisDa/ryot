import { configureApprovedDependencyRuntime } from "@ryot-io/plugin-backend-sdk/dependency-runtime";

import type { SandboxInvocation } from "../protocol/messages";
import { isString, uncurry } from "./primordials";
import { isRecord } from "./utilities";

const nativeDate = globalThis.Date;
const nativeMath = globalThis.Math;
const nativeCrypto = globalThis.crypto;
const nativePerformance = globalThis.performance;
const nativeError = globalThis.Error;
const nativeString = globalThis.String;
const nativeUint8Array = globalThis.Uint8Array;
const nativeDateParse = nativeDate.parse.bind(nativeDate);
const nativeDateUtc = nativeDate.UTC.bind(nativeDate);
const mathFloor = Math.floor;
const mathImul = Math.imul;
const stringPadStart = uncurry(String.prototype, "padStart", isString);
const dateToString = uncurry(nativeDate.prototype, "toString", isString);
const numberToString = uncurry(Number.prototype, "toString", isString);
const nativeFunction = globalThis.Function;
const nativeProxy = globalThis.Proxy;
const reflectConstruct: (
	target: Parameters<typeof Reflect.construct>[0],
	args: ArrayLike<unknown>,
	newTarget?: Parameters<typeof Reflect.construct>[2],
) => object = Reflect.construct;
const reflectGet: (target: object, key: PropertyKey, receiver?: unknown) => unknown = Reflect.get;
const reflectApply: (
	target: Parameters<typeof Reflect.apply>[0],
	thisArgument: unknown,
	args: ArrayLike<unknown>,
) => unknown = Reflect.apply;
const objectDefineProperty = Object.defineProperty;
const objectSetPrototypeOf = Object.setPrototypeOf;
const objectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const reflectDeleteProperty = Reflect.deleteProperty;
const nativeDateTimeFormat = reflectGet(Intl, "DateTimeFormat");
const nativeDateTimeFormatPrototype: unknown =
	typeof nativeDateTimeFormat === "function" ? nativeDateTimeFormat.prototype : undefined;
const nativeDateTimeFormatDescriptor = isRecord(nativeDateTimeFormatPrototype)
	? objectGetOwnPropertyDescriptor(nativeDateTimeFormatPrototype, "format")
	: undefined;
const nativeDateTimeFormatGetFormat: unknown =
	nativeDateTimeFormatDescriptor === undefined
		? undefined
		: reflectGet(nativeDateTimeFormatDescriptor, "get");
const nativeDateTimeFormatToParts: unknown = isRecord(nativeDateTimeFormatPrototype)
	? objectGetOwnPropertyDescriptor(nativeDateTimeFormatPrototype, "formatToParts")?.value
	: undefined;
const generatorFunction = function* () {}.constructor;

const blockedNondeterminism = (code: string, name: string) => () => {
	throw new nativeError(code + " cannot use ambient nondeterminism: " + name);
};

const makeGlobalReplacements = () => {
	const restores: Array<() => void> = [];
	const define = (target: object, name: PropertyKey, replacement: PropertyDescriptor) => {
		const descriptor = objectGetOwnPropertyDescriptor(target, name);
		objectDefineProperty(target, name, {
			...replacement,
			configurable: true,
			enumerable: descriptor?.enumerable ?? false,
		});
		restores[restores.length] = () => {
			if (descriptor) {
				objectDefineProperty(target, name, descriptor);
			} else {
				reflectDeleteProperty(target, name);
			}
		};
	};
	return {
		replace: (target: object, name: PropertyKey, value: unknown) => define(target, name, { value }),
		replaceGetter: (target: object, name: PropertyKey, get: () => unknown) =>
			define(target, name, { get }),
		restore: () => {
			for (let index = restores.length - 1; index >= 0; index -= 1) {
				restores[index]?.();
			}
			restores.length = 0;
		},
	};
};

const makeDateProxy = (
	call: () => string,
	construct: NonNullable<ProxyHandler<() => string>["construct"]>,
	now: () => number,
) => {
	const date = new nativeProxy(
		function () {
			return call();
		},
		{ construct },
	);
	objectSetPrototypeOf(date.prototype, nativeDate.prototype);
	objectDefineProperty(date.prototype, "constructor", { value: date });
	objectDefineProperty(date, "now", { value: now });
	objectDefineProperty(date, "UTC", { value: nativeDateUtc });
	objectDefineProperty(date, "parse", { value: nativeDateParse });
	return date;
};

type ApprovedDependencyRuntime = {
	readonly configure: (invocation: SandboxInvocation) => void;
	readonly withGlobals: <A>(operation: () => Promise<A>) => Promise<A>;
};

const makeApprovedDependencyRuntime = (): ApprovedDependencyRuntime => {
	const epoch = "1970-01-01T00:00:00.000Z";
	let startedAt = epoch;
	let randomState = 2_166_136_261;
	let active = 0;
	let enabled = false;
	let globals: undefined | ReturnType<typeof makeGlobalReplacements>;

	const configure = (invocation: SandboxInvocation) => {
		randomState = 2_166_136_261;
		// A build declares the same manifest from the same source, so a declaration has fixed inputs.
		if (invocation.mode === "declaration") {
			enabled = true;
			startedAt = epoch;
			return;
		}
		const workflowExecutionId = invocation.workflowExecutionId;
		enabled = workflowExecutionId !== undefined || invocation.metadata.kind === "workflow";
		startedAt = invocation.startedAt;
		const seed = workflowExecutionId ?? invocation.executionId;
		for (let index = 0; index < seed.length; index += 1) {
			randomState = mathImul(randomState ^ seed.charCodeAt(index), 16_777_619) >>> 0;
		}
	};

	const nextRandom = () => {
		randomState = mathImul(randomState ^ (randomState >>> 13), 1_664_525) + 1_013_904_223;
		return (randomState >>> 0) / 4_294_967_296;
	};

	const deterministicDate = makeDateProxy(
		() => nativeString(dateToString(new nativeDate(startedAt))),
		(_target, args, newTarget) =>
			reflectConstruct(nativeDate, args.length === 0 ? [startedAt] : args, newTarget),
		() => nativeDateParse(startedAt),
	);

	// oxlint-disable-next-line effecttsgo/async-function -- The SDK approved-dependency callback is Promise-native.
	const withGlobals = async <A>(operation: () => Promise<A>) => {
		if (!enabled) {
			return operation();
		}
		if (active === 0) {
			globals = makeGlobalReplacements();
			globals.replace(globalThis, "Date", deterministicDate);
			globals.replace(nativeMath, "random", nextRandom);
			globals.replace(nativeCrypto, "randomUUID", () => {
				const bytes = new nativeUint8Array(16);
				for (let index = 0; index < bytes.length; index += 1) {
					bytes[index] = mathFloor(nextRandom() * 256);
				}
				bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
				bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
				let uuid = "";
				for (let index = 0; index < bytes.length; index += 1) {
					if (index === 4 || index === 6 || index === 8 || index === 10) {
						uuid += "-";
					}
					uuid += nativeString(
						stringPadStart(nativeString(numberToString(bytes[index] ?? 0, 16)), 2, "0"),
					);
				}
				return uuid;
			});
			globals.replace(nativeCrypto, "getRandomValues", (value: ArrayBufferView) => {
				const bytes = new nativeUint8Array(value.buffer, value.byteOffset, value.byteLength);
				for (let index = 0; index < bytes.length; index += 1) {
					bytes[index] = mathFloor(nextRandom() * 256);
				}
				return value;
			});
		}
		active += 1;
		try {
			return await operation();
		} finally {
			active -= 1;
			if (active === 0) {
				globals?.restore();
				globals = undefined;
			}
		}
	};

	return { configure, withGlobals };
};

export const approvedDependencyRuntime = makeApprovedDependencyRuntime();
const asyncFunction = approvedDependencyRuntime.withGlobals.constructor;
configureApprovedDependencyRuntime(approvedDependencyRuntime.withGlobals);

export const disableCodeGeneration = () => {
	for (const name of ["eval", "Function", "Worker", "SharedWorker"]) {
		if (name in globalThis) {
			objectDefineProperty(globalThis, name, {
				writable: false,
				value: undefined,
				enumerable: false,
				configurable: false,
			});
		}
	}
	for (const constructor of [nativeFunction, asyncFunction, generatorFunction]) {
		objectDefineProperty(constructor.prototype, "constructor", {
			writable: false,
			value: undefined,
			enumerable: false,
			configurable: false,
		});
	}
	// The isolate-level string-codegen policy also blocks the async-generator constructor.
};

const installDeterminismGuard = (code: string, now: () => number) => {
	const globals = makeGlobalReplacements();
	const guardedDate = makeDateProxy(
		() => {
			throw new nativeError(code + " cannot call ambient Date()");
		},
		(_target, args, newTarget) => {
			if (args.length === 0) {
				throw new nativeError(code + " cannot construct an ambient current date with new Date()");
			}
			return reflectConstruct(nativeDate, args, newTarget);
		},
		now,
	);

	try {
		globals.replace(globalThis, "Date", guardedDate);
		globals.replace(nativeDate.prototype, "constructor", guardedDate);
		globals.replace(nativeMath, "random", blockedNondeterminism(code, "Math.random"));
		globals.replace(nativeCrypto, "randomUUID", blockedNondeterminism(code, "crypto.randomUUID"));
		globals.replace(
			nativeCrypto,
			"getRandomValues",
			blockedNondeterminism(code, "crypto.getRandomValues"),
		);
		globals.replace(nativePerformance, "now", blockedNondeterminism(code, "performance.now"));
		// Formatting without a date formats the current time.
		if (isRecord(nativeDateTimeFormatPrototype)) {
			const getFormat = nativeDateTimeFormatGetFormat;
			if (typeof getFormat === "function") {
				const blockedFormat = blockedNondeterminism(code, "Intl.DateTimeFormat#format()");
				globals.replaceGetter(nativeDateTimeFormatPrototype, "format", function (this: unknown) {
					const format = reflectApply(getFormat, this, []);
					if (typeof format !== "function") {
						return format;
					}
					return (date?: unknown) =>
						date === undefined ? blockedFormat() : reflectApply(format, undefined, [date]);
				});
			}
			const formatToParts = nativeDateTimeFormatToParts;
			if (typeof formatToParts === "function") {
				const blockedFormatToParts = blockedNondeterminism(
					code,
					"Intl.DateTimeFormat#formatToParts()",
				);
				globals.replace(
					nativeDateTimeFormatPrototype,
					"formatToParts",
					function (this: unknown, date?: unknown) {
						return date === undefined
							? blockedFormatToParts()
							: reflectApply(formatToParts, this, [date]);
					},
				);
			}
		}

		const temporal = reflectGet(globalThis, "Temporal");
		if (isRecord(temporal)) {
			const temporalNow = reflectGet(temporal, "Now");
			if (isRecord(temporalNow)) {
				const blockedTemporalNow = blockedNondeterminism(code, "Temporal.Now");
				const guardedTemporalNow = new nativeProxy(temporalNow, {
					get: (target, name, receiver) => {
						const value = reflectGet(target, name, receiver);
						return typeof value === "function" ? blockedTemporalNow : value;
					},
				});
				globals.replace(temporal, "Now", guardedTemporalNow);
			}
		}
	} catch (error) {
		globals.restore();
		throw error instanceof nativeError ? error : new nativeError(nativeString(error));
	}

	return globals.restore;
};

export const installWorkflowDeterminismGuard = () =>
	installDeterminismGuard("Workflow code", () => 0);

/** A declaration has no clock of its own, so `Date.now()` fails as well. */
export const installDeclarationDeterminismGuard = () =>
	installDeterminismGuard(
		"Declaration code",
		blockedNondeterminism("Declaration code", "Date.now"),
	);
