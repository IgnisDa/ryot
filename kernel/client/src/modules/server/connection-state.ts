type ConnectionAction =
	| { readonly type: "failed" }
	| { readonly type: "changed" }
	| { readonly type: "started" }
	| { readonly type: "succeeded" }
	| { readonly type: "network-access-needed" }
	| { readonly type: "network-access-denied" };

type ConnectionState =
	| { readonly status: "idle" }
	| { readonly status: "error" }
	| { readonly status: "success" }
	| { readonly status: "checking" }
	| { readonly status: "network-access-needed" }
	| { readonly status: "network-access-denied" };

export const initialConnectionState: ConnectionState = { status: "idle" };

export function reduceConnectionState(
	_state: ConnectionState,
	action: ConnectionAction,
): ConnectionState {
	if (action.type === "started") {
		return { status: "checking" };
	}
	if (action.type === "failed") {
		return { status: "error" };
	}
	if (action.type === "succeeded") {
		return { status: "success" };
	}
	if (action.type === "network-access-needed" || action.type === "network-access-denied") {
		return { status: action.type };
	}
	return initialConnectionState;
}
