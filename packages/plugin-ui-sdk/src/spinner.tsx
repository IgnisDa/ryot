import clsx from "clsx";

export function Spinner(props: { readonly className?: string }) {
	return (
		<span
			aria-hidden="true"
			className={clsx(
				"size-4 shrink-0 animate-spin rounded-full border-2 border-current border-r-transparent motion-reduce:animate-[spin_1.6s_linear_infinite]",
				props.className,
			)}
		/>
	);
}
