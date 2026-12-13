import { afterEach, describe, expect } from "bun:test";

import type { TrackerLocation } from "@ryot-io/contract/modules/applications/trackers";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";
import { useState } from "react";

import { TestKernelI18nProvider } from "#/modules/i18n/provider.test-support";

import { LocationInput } from "./location-input";

type Request = {
	readonly fail: (code: number) => void;
	readonly succeed: (latitude: number, longitude: number) => void;
};

const installGeolocation = () => {
	const requests: Request[] = [];
	const geolocation: Geolocation = {
		watchPosition: () => 0,
		clearWatch: () => undefined,
		getCurrentPosition: (success, failure) => {
			requests.push({
				fail: (code) =>
					failure?.({
						code,
						TIMEOUT: 3,
						message: "",
						PERMISSION_DENIED: 1,
						POSITION_UNAVAILABLE: 2,
					}),
				succeed: (latitude, longitude) =>
					success({
						timestamp: 0,
						toJSON: () => ({}),
						coords: {
							latitude,
							longitude,
							speed: null,
							accuracy: 10,
							heading: null,
							altitude: null,
							toJSON: () => ({}),
							altitudeAccuracy: null,
						},
					}),
			});
		},
	};
	Object.defineProperty(navigator, "geolocation", { value: geolocation, configurable: true });
	return requests;
};

const settle = (respond: () => void) =>
	Effect.promise(() =>
		act(() => Effect.runPromise(Effect.sync(respond).pipe(Effect.andThen(Effect.yieldNow)))),
	);

afterEach(() => {
	Reflect.deleteProperty(navigator, "geolocation");
});

function Harness(props: {
	readonly disabled?: boolean;
	readonly initial?: TrackerLocation;
	readonly changes: (undefined | TrackerLocation)[];
}) {
	const [value, setValue] = useState(props.initial);
	return (
		<TestKernelI18nProvider>
			<LocationInput
				value={value}
				disabled={props.disabled ?? false}
				onChange={(next) => {
					props.changes.push(next);
					setValue(next);
				}}
			/>
		</TestKernelI18nProvider>
	);
}

const latitude = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Latitude" });
const longitude = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Longitude" });
const locate = () => screen.getByRole("button", { name: "Use my location" });

describe("location input", () => {
	it.live("asks for the device location only when the person chooses to", () =>
		Effect.gen(function* () {
			const requests = installGeolocation();
			const changes: (undefined | TrackerLocation)[] = [];
			render(<Harness changes={changes} />);
			expect(requests).toHaveLength(0);

			fireEvent.click(locate());
			expect(requests).toHaveLength(1);
			yield* settle(() => requests[0]?.succeed(48.8566141, 2.3522219));
			yield* Effect.promise(() =>
				waitFor(() =>
					expect(changes).toEqual([{ kind: "location", latitude: 48.85661, longitude: 2.35222 }]),
				),
			);
			expect(latitude().value).toBe("48.85661");
			expect(longitude().value).toBe("2.35222");
		}),
	);

	it.live("explains a refused permission and a failed lookup without changing the value", () =>
		Effect.gen(function* () {
			const requests = installGeolocation();
			const changes: (undefined | TrackerLocation)[] = [];
			render(<Harness changes={changes} />);

			fireEvent.click(locate());
			yield* settle(() => requests[0]?.fail(1));
			yield* Effect.promise(() => waitFor(() => screen.getByText(/Location access is off/)));

			fireEvent.click(locate());
			yield* settle(() => requests[1]?.fail(3));
			yield* Effect.promise(() =>
				waitFor(() => screen.getByText("Couldn't find your location. Try again.")),
			);
			expect(screen.queryByText(/Location access is off/)).toBeNull();
			expect(changes).toEqual([]);
		}),
	);

	it("hides the location request when the device can't provide one", () => {
		render(<Harness changes={[]} />);
		expect(screen.queryByRole("button", { name: "Use my location" })).toBeNull();
	});

	it("blocks every change while disabled", () => {
		const requests = installGeolocation();
		const changes: (undefined | TrackerLocation)[] = [];
		render(
			<Harness
				disabled
				changes={changes}
				initial={{ latitude: 1, longitude: 2, kind: "location" }}
			/>,
		);

		fireEvent.click(locate());
		fireEvent.keyDown(screen.getByRole("application", { name: "Map" }), { key: "Enter" });
		expect(latitude().disabled).toBe(true);
		expect(longitude().disabled).toBe(true);
		expect(
			screen.getByRole<HTMLButtonElement>("button", { name: "Remove location" }).disabled,
		).toBe(true);
		expect(requests).toHaveLength(0);
		expect(changes).toEqual([]);
	});

	it("accepts typed coordinates and reports out-of-range ones", () => {
		const changes: (undefined | TrackerLocation)[] = [];
		render(<Harness changes={changes} />);

		fireEvent.change(latitude(), { target: { value: "-33,8688" } });
		expect(changes).toEqual([]);
		fireEvent.change(longitude(), { target: { value: "151.2093" } });
		expect(changes).toEqual([{ kind: "location", latitude: -33.8688, longitude: 151.2093 }]);

		fireEvent.change(longitude(), { target: { value: "190" } });
		fireEvent.blur(longitude());
		expect(changes.at(-1)).toBeUndefined();
		expect(screen.getByText("Enter a longitude from -180 to 180.")).toBeTruthy();
		expect(latitude().value).toBe("-33,8688");
	});

	it("places the pin at the map center from the keyboard and removes it", () => {
		const changes: (undefined | TrackerLocation)[] = [];
		render(<Harness changes={changes} />);
		const map = screen.getByRole("application", { name: "Map" });

		fireEvent.keyDown(map, { key: "+" });
		fireEvent.keyDown(map, { key: "Enter" });
		expect(changes).toEqual([{ latitude: 0, longitude: 0, kind: "location" }]);
		expect(latitude().value).toBe("0");

		fireEvent.click(screen.getByRole("button", { name: "Remove location" }));
		expect(changes.at(-1)).toBeUndefined();
		expect(latitude().value).toBe("");
		expect(screen.queryByRole("button", { name: "Remove location" })).toBeNull();
	});
});
