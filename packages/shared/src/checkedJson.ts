import {
	compile,
	map,
	type Optional,
	type Properties,
	type Static,
	unknown,
	type Validator,
} from "@earendil-works/pi-schema";

type Accepted<Field> = Field extends Optional<infer S> ? Static<S> : Static<Field>;
type Fitting<Owner, Fields> = {
	[K in keyof Fields]: K extends keyof Owner
		? NonNullable<Owner[K]> extends Accepted<Fields[K]>
			? Fields[K]
			: never
		: never;
};

export const fieldsOf =
	<Owner>() =>
	<const F extends Properties>(fields: F & Fitting<Owner, F>): F =>
		fields;

const jsonObject = compile(map(unknown()));

export function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

function topField(path: string): string | undefined {
	return path.split("/")[1]?.replaceAll("~1", "/").replaceAll("~0", "~");
}

export function keepValidFields<T>(value: unknown, validator: Validator<T>): T | null {
	if (validator.check(value)) return value;
	if (!jsonObject.check(value)) return null;
	const refused = new Set(validator.errors(value).map((error) => topField(error.path)));
	const kept = Object.fromEntries(Object.entries(value).filter(([field]) => !refused.has(field)));
	return validator.check(kept) ? kept : null;
}
