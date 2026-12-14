import { isImeComposing } from "@thinkrail/ui/keyboard";
import {
	type ChangeEvent,
	type KeyboardEvent,
	useEffect,
	useInsertionEffect,
	useRef,
	useState,
} from "react";
import { focusUnitStop } from "./settingsWalk";

export const SETTINGS_INPUT =
	"h-32 rounded-sm border border-control-border-default bg-control-bg px-8 tr-text-ui text-text-default placeholder:text-text-subtle focus:border-control-border-active focus-visible:focus-ring disabled:border-control-disabled-border disabled:bg-control-disabled-bg disabled:text-control-disabled-text aria-invalid:border-feedback-error";

export interface DraftEscape {
	readonly next: string;
	readonly reverted: boolean;
}

export function escapeDraft(draft: string, authoritative: string): DraftEscape {
	return draft === authoritative
		? { next: draft, reverted: false }
		: { next: authoritative, reverted: true };
}

export function shouldCommitDraft({
	draft,
	invalid,
	submitted,
	authoritative,
	edited,
}: {
	draft: string;
	invalid: boolean;
	submitted: string | null;
	authoritative: string;
	edited: boolean;
}): boolean {
	return edited && !invalid && draft !== submitted && draft !== authoritative;
}

export interface SettingsDraftOptions {
	saved: string;
	isValid: (draft: string) => boolean;
	normalize?: (draft: string) => string;
	commit: (draft: string) => undefined | Promise<boolean>;
	onEdit?: () => void;
}

export interface SettingsDraft {
	draft: string;
	invalid: boolean;
	dirty: boolean;
	setDraft: (next: string) => void;
	submit: (next: string) => void;
	commitDraft: () => void;
	discard: () => string;
	inputProps: {
		value: string;
		"aria-invalid": boolean;
		onChange: (event: ChangeEvent<HTMLInputElement>) => void;
		onBlur: () => void;
		onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
	};
}

export function useSettingsDraft({
	saved,
	isValid,
	normalize,
	commit,
	onEdit,
}: SettingsDraftOptions): SettingsDraft {
	const [draft, setDraftState] = useState(saved);
	const savedRef = useRef(saved);
	const editingRef = useRef(false);
	const submittedRef = useRef<string | null>(null);
	const pendingRef = useRef<{ value: string }[]>([]);
	useInsertionEffect(() => {
		savedRef.current = saved;
	});
	useEffect(() => {
		const pending = pendingRef.current;
		pending.splice(0, pending.findIndex((entry) => entry.value === saved) + 1);
		if (pending.length > 0 || editingRef.current) return;
		submittedRef.current = null;
		setDraftState(saved);
	}, [saved]);
	const invalid = !isValid(draft);

	const authoritative = () => pendingRef.current.at(-1)?.value ?? savedRef.current;
	const setDraft = (next: string) => {
		editingRef.current = true;
		submittedRef.current = null;
		setDraftState(next);
		onEdit?.();
	};
	const submit = (next: string) => {
		editingRef.current = false;
		submittedRef.current = next;
		setDraftState(next);
		const stored = commit(next);
		if (!stored) return;
		const entry = { value: next };
		pendingRef.current.push(entry);
		void stored.then((ok) => {
			const pending = pendingRef.current;
			const index = pending.indexOf(entry);
			if (index >= 0) pending.splice(index, 1);
			if (ok || submittedRef.current !== next) return;
			submittedRef.current = null;
			if (!editingRef.current) setDraftState(authoritative());
		});
	};
	const commitDraft = () => {
		const edited = editingRef.current;
		editingRef.current = false;
		const next = normalize && !invalid ? normalize(draft) : draft;
		const go = shouldCommitDraft({
			draft: next,
			invalid,
			submitted: submittedRef.current,
			authoritative: authoritative(),
			edited,
		});
		if (go) submit(next);
		else if (next !== draft) setDraftState(next);
	};

	const discard = () => {
		editingRef.current = false;
		submittedRef.current = pendingRef.current.at(-1)?.value ?? null;
		const restored = authoritative();
		setDraftState(restored);
		return restored;
	};

	return {
		draft,
		invalid,
		dirty: draft !== saved,
		setDraft,
		submit,
		commitDraft,
		discard,
		inputProps: {
			value: draft,
			"aria-invalid": invalid,
			onChange: (event) => setDraft(event.currentTarget.value),
			onBlur: commitDraft,
			onKeyDown: (event) => {
				if (isImeComposing(event.nativeEvent)) return;
				if (event.key === "Enter") {
					event.preventDefault();
					commitDraft();
					if (!invalid) focusUnitStop<HTMLElement>(event.currentTarget);
					return;
				}
				if (event.key !== "Escape") return;
				const step = escapeDraft(draft, authoritative());
				if (!step.reverted) return;
				event.preventDefault();
				editingRef.current = false;
				setDraftState(step.next);
				onEdit?.();
			},
		},
	};
}
