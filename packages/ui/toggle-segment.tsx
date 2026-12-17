export function ToggleSegment({
	testid,
	label,
	active,
	disabled = false,
	onClick,
}: {
	testid: string;
	label: string;
	active: boolean;
	disabled?: boolean;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			tabIndex={0}
			data-testid={testid}
			data-active={active}
			aria-pressed={active}
			disabled={disabled}
			className={`inline-flex h-20 items-center rounded-sm px-8 tr-text-metadata focus-visible:focus-ring-inset ${
				active
					? "bg-control-bg-selected text-text-default"
					: "text-text-muted hover:bg-control-bg-hovered hover:text-text-default disabled:text-control-disabled-text disabled:hover:bg-transparent"
			}`}
			onClick={onClick}
		>
			{label}
		</button>
	);
}
