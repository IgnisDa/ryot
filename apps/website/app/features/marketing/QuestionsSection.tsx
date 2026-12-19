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
		question: "Can I send a collection to someone without a Ryot account?",
		answer:
			"Yes. Choose Share, check the page and send the link. Anyone with it can open the page and save what they see. You can share one page for free. With Pro you can share more pages, keep them up to date and give them a public address. If you host Ryot yourself, visitors need to be able to reach your server.",
	},
	{
		question: "Where does Ryo send my data?",
		answer:
			"To the AI service that you, or whoever runs your Ryot, set up. If you run Ryot yourself, pick an AI that runs on your own computer and your library never leaves your network.",
	},
	{
		question: "Can Ryot track something it doesn't know about?",
		answer:
			"Yes. Create a tracker for it, such as a log of restaurants you've tried, and choose what you note each time. If one movie or book is missing, add it yourself. For something bigger, like a new place to search or a screen of your own, use a plugin. Ryo can build one for you.",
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
