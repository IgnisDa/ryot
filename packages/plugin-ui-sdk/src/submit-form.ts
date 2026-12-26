type SubmittableForm = {
	readonly handleSubmit: () => unknown;
	readonly state: { readonly isSubmitting: boolean };
};

/** Submits a form on a click or key press, unless it is already submitting. */
export const submitForm = (form: SubmittableForm) => {
	if (!form.state.isSubmitting) {
		void form.handleSubmit();
	}
};
