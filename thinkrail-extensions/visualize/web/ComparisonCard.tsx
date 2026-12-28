import { RiCheckLine as Check, RiCloseLine as X } from "@remixicon/react";
import { useT } from "@thinkrail/extension-sdk/i18n";
import { MermaidView } from "@thinkrail/extension-sdk/resources";
import { strArg, type ToolRenderProps } from "@thinkrail/extension-sdk/web";
import { parseComparisonOptions } from "./args";

export function ComparisonCard({ args }: ToolRenderProps) {
	const t = useT();
	const title = strArg(args, "title");
	const options = parseComparisonOptions(args.options);

	if (options.length === 0) {
		return (
			<span className="text-text-muted tr-text-metadata italic">
				{t("visualize.comparison.empty")}
			</span>
		);
	}
	return (
		<div data-testid="tool-visualize-comparison" className="flex flex-col gap-8">
			{title ? <div className="tr-title-compact text-text-default">{title}</div> : null}
			<div className="grid gap-8 sm:grid-cols-2">
				{options.map((opt) => (
					<div
						key={opt.name}
						data-recommended={opt.recommended || undefined}
						className={`flex flex-col gap-4 rounded-sm border p-8 ${
							opt.recommended ? "border-primary bg-container-elevated-bg" : "border-border-default"
						}`}
					>
						<div className="flex items-center gap-4">
							<span className="tr-text-ui text-text-default">{opt.name}</span>
							{opt.recommended ? (
								<span className="rounded-sm bg-primary px-8 py-2 text-text-on-primary tr-text-metadata">
									{t("visualize.comparison.recommended")}
								</span>
							) : null}
						</div>
						{opt.description ? (
							<p className="text-text-muted tr-text-metadata">{opt.description}</p>
						) : null}
						{opt.pros.length > 0 ? (
							<ul className="flex flex-col gap-2">
								{opt.pros.map((p) => (
									<li key={p} className="flex items-start gap-4 text-text-default tr-text-metadata">
										<Check className="mt-2 size-12 shrink-0 text-feedback-success" />
										<span>{p}</span>
									</li>
								))}
							</ul>
						) : null}
						{opt.cons.length > 0 ? (
							<ul className="flex flex-col gap-2">
								{opt.cons.map((c) => (
									<li key={c} className="flex items-start gap-4 text-text-default tr-text-metadata">
										<X className="mt-2 size-12 shrink-0 text-feedback-error" />
										<span>{c}</span>
									</li>
								))}
							</ul>
						) : null}
						{opt.mermaid ? <MermaidView source={opt.mermaid} title={opt.name} /> : null}
					</div>
				))}
			</div>
		</div>
	);
}
