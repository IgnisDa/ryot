import { LifeBuoy } from "lucide-react";
import { Link } from "react-router";
import { $path } from "safe-routes";
import { SectionHeader } from "~/lib/components/SectionHeader";
import { Button } from "~/lib/components/ui/button";
import { Card, CardContent } from "~/lib/components/ui/card";

export const ContactSection = () => {
	return (
		<section id="contact" className="py-20 bg-muted/30">
			<div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
				<SectionHeader
					subtitle="Get in Touch"
					title="Have Questions? We're Here to Help"
					maxWidth="max-w-2xl"
					description="Whether you need technical support, have feature requests, or want to learn more about Ryot, we'd love to hear from you."
				/>
				<Card className="max-w-2xl mx-auto border-2 rounded-xl">
					<CardContent className="p-8 text-center space-y-4">
						<LifeBuoy className="w-12 h-12 text-primary mx-auto" />
						<p className="text-muted-foreground">
							Open a support ticket and follow the conversation on ryot.io.
							We'll email you whenever there's a reply.
						</p>
						<Link to={$path("/support")} className="inline-block">
							<Button size="lg">Open a support ticket</Button>
						</Link>
					</CardContent>
				</Card>
			</div>
		</section>
	);
};
