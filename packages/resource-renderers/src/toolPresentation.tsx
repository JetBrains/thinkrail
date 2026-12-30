import { type ComponentType, createContext, type ReactNode, useContext } from "react";

interface ToolFileLinkProps {
	path: string;
	workspaceRoot?: string | undefined;
	onOpenFile?: ((path: string) => void) | undefined;
	disabled?: boolean;
	className?: string;
}

interface CollapsibleProps {
	id: string;
	text: string;
	children: ReactNode;
}

interface ToolPresentation {
	ToolFileLink: ComponentType<ToolFileLinkProps>;
	Collapsible: ComponentType<CollapsibleProps>;
}

const ToolPresentationContext = createContext<ToolPresentation | null>(null);
export const ToolPresentationProvider = ToolPresentationContext.Provider;

export function ToolFileLink(props: ToolFileLinkProps) {
	const Link = useContext(ToolPresentationContext)?.ToolFileLink;
	return Link ? <Link {...props} /> : <span className={props.className}>{props.path}</span>;
}

export function Collapsible(props: CollapsibleProps) {
	const Fold = useContext(ToolPresentationContext)?.Collapsible;
	return Fold ? <Fold {...props} /> : props.children;
}
