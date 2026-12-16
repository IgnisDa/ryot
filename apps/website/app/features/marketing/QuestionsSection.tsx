import type { ReactNode } from "react";

const questions = [
	{
		question: "Is Ryot open source?",
		answer:
			"It's source available under the Elastic License 2.0. You can read, run and change it, and self-hosting is free. You can't sell it as a hosted service.",
	},
	{
		question: "Do I need Pro?",
		answer:
			"No. Without it you get Media, Fitness, your own trackers, imports, sync, the calendar, reminders and backups. Pro adds the features listed above.",
	},
	{
		question: "Where does Ryo send my data?",
		answer:
			"To the AI provider you or your server administrator set up. Use a model running on your own computer and your library never leaves your network.",
	},
	{
		question: "Can Ryot track something it doesn't know about?",
		answer:
			"Yes. Create a tracker for it, such as a log of restaurants you've tried, and choose what you note each time. No code needed. For a single missing movie or book, add it yourself. Plugins are for changes that need code, such as a new search source or new screens.",
	},
	{
		question: "Can I move from Cloud to my own server?",
		answer:
			"Yes. Download a backup from Cloud and restore it on your server. Your history, collections and uploaded files come with it.",
	},
];

export const QuestionsSection = (props: { contact: ReactNode }) => (
	<section id="questions" className="sec">
		<div className="wrap faq">
			<div>
				<h2>Questions</h2>
				<div className="qa">
					{questions.map((item) => (
						<div key={item.question}>
							<h3>{item.question}</h3>
							<p>{item.answer}</p>
						</div>
					))}
				</div>
			</div>
			{props.contact}
		</div>
	</section>
);
