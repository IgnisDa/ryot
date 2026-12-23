import type { ReactNode } from "react";

const questions = [
	{
		question: "Is Ryot open source?",
		answer:
			"Not quite. The code is public under the Elastic License 2.0, so you can read it, change it and run it yourself for free. You just can't sell Ryot as a hosted service.",
	},
	{
		question: "Do I need Pro?",
		answer:
			"No. Without it you can track your movies, shows, books, games and workouts, make your own trackers, import your history, sync with apps like Plex, and use the calendar, reminders and backups. Pro adds Ryo and the extras listed above.",
	},
	{
		question: "Where does Ryo send my data?",
		answer:
			"To the AI service that you, or whoever runs your Ryot, set up. If you run Ryot yourself, pick an AI that runs on your own computer and your library never leaves your network.",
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
