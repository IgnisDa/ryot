import { describe, expect, it } from "bun:test";

import { render } from "./i18n.test-support";
import { EntityArtWell } from "./sync";

const artWell = (state: "failed" | "absent" | "pending") =>
	render(<EntityArtWell state={state} url={undefined} className="art" monogram="example" />)
		.container;

describe("EntityArtWell", () => {
	it("shows a populating pip while population is pending", () => {
		const well = artWell("pending");

		expect(well.querySelector(".animate-sync-pulse")).not.toBeNull();
	});

	it("shows the plain monogram without a pip after a failed population", () => {
		const failed = artWell("failed");

		expect(failed.textContent).toBe("E");
		expect(failed.querySelector(".animate-sync-pulse")).toBeNull();
		expect(failed.innerHTML).toBe(artWell("absent").innerHTML);
	});
});
