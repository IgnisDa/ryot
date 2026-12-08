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
			"No. Without it you get Media and Fitness, imports, sync, the calendar, reminders and backups. Pro adds the features in the table above.",
	},
	{
		question: "Where does Ryo send my data?",
		answer:
			"To the model provider set up on your server. Use a local model through Ollama and your library never leaves your network.",
	},
	{
		question: "Can Ryot track something it doesn't know about?",
		answer:
			"Yes. A plugin can add any kind of thing, with its own fields and screens. For a single missing movie or book, add it as your own entry; no code needed.",
	},
	{
		question: "Can I move from Cloud to my own server?",
		answer:
			"Yes. Download a backup from Cloud and restore it on your server. Your history, collections and uploaded files come with it.",
	},
	{
		question: "Can I try it before paying?",
		answer:
			"Open the demo in your browser, or start a Cloud trial: 7 days on monthly plans and 14 days on yearly ones.",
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
