import {
	arr,
	bool,
	compile,
	int,
	lit,
	map,
	num,
	obj,
	oneOf,
	opt,
	type Schema,
	type Static,
	str,
	union,
	unknown,
	type Validator,
} from "@earendil-works/pi-schema";
import type {
	MultipleSurveyQuestion,
	RatingSurveyQuestion,
	Survey,
	SurveyAppearance,
	SurveyQuestion,
	SurveyQuestionTranslation,
	SurveyTranslation,
} from "@posthog/core";
import { fieldsOf, keepValidFields } from "@thinkrail/shared/checkedJson";

const open = { open: true } as const;
const optText = opt(str());
const optFlag = opt(bool());
const count = int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });

export const RATING_SCALES = [3, 5, 7, 10] as const;
export const LANGUAGE_KEY = /^[a-z]{2,3}(-[a-z0-9]{2,8}){0,3}$/;
const UUID_PATTERN =
	"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$";

const surveyList = compile(union([arr(unknown()), obj({ surveys: arr(unknown()) }, open)]));

export function readSurveyList(payload: unknown): unknown[] {
	if (!surveyList.check(payload)) return [];
	return Array.isArray(payload) ? payload : payload.surveys;
}

const SurveyEntry = obj(
	{
		...fieldsOf<Survey>()({
			id: str(),
			start_date: str(),
			end_date: optText,
			current_iteration: opt(count),
			questions: arr(unknown()),
			appearance: opt(unknown()),
			conditions: opt(unknown()),
			translations: opt(unknown()),
		}),
		name: lit("in-app-feedback"),
		archived: optFlag,
	},
	open,
);
export type SurveyEntry = Static<typeof SurveyEntry>;
const surveyEntry = compile(SurveyEntry);

export function readSurveyEntry(value: unknown): SurveyEntry | null {
	return keepValidFields(value, surveyEntry);
}

const appearance = compile(
	obj(
		fieldsOf<SurveyAppearance>()({
			placeholder: optText,
			displayThankYouMessage: optFlag,
			thankYouMessageHeader: optText,
			shuffleQuestions: optFlag,
		}),
		open,
	),
);

export function readAppearance(value: unknown) {
	return keepValidFields(value, appearance) ?? {};
}

const conditions = compile(
	obj(
		fieldsOf<NonNullable<Survey["conditions"]>>()({ seenSurveyWaitPeriodInDays: opt(num()) }),
		open,
	),
);

export function readConditions(value: unknown) {
	return keepValidFields(value, conditions) ?? {};
}

const QuestionType: Schema<Exclude<SurveyQuestion["type"], "link">> = oneOf([
	"open",
	"single_choice",
	"multiple_choice",
	"rating",
]);
const RatingScale: Schema<Exclude<RatingSurveyQuestion["scale"], 2>> = oneOf(RATING_SCALES);

const Question = obj(
	{
		...fieldsOf<SurveyQuestion>()({
			id: str(),
			question: str(),
			description: optText,
			optional: optFlag,
			translations: opt(unknown()),
		}),
		...fieldsOf<MultipleSurveyQuestion>()({
			choices: opt(arr(str())),
			hasOpenChoice: optFlag,
			shuffleOptions: optFlag,
		}),
		...fieldsOf<RatingSurveyQuestion>()({
			display: optText,
			lowerBoundLabel: optText,
			upperBoundLabel: optText,
		}),
		type: QuestionType,
		scale: opt(RatingScale),
	},
	open,
);
export type SurveyQuestionRow = Static<typeof Question>;
const question = compile(Question);

export function readQuestion(value: unknown): SurveyQuestionRow | null {
	return keepValidFields(value, question);
}

export const thankYouTranslation = compile(
	obj(fieldsOf<SurveyTranslation>()({ thankYouMessageHeader: optText }), open),
);

const QuestionTranslation = obj(
	fieldsOf<SurveyQuestionTranslation>()({
		question: optText,
		description: optText,
		choices: opt(arr(str())),
		lowerBoundLabel: optText,
		upperBoundLabel: optText,
	}),
	open,
);
export type QuestionTranslation = Static<typeof QuestionTranslation>;
export const questionTranslation = compile(QuestionTranslation);

const translationMap = compile(map(unknown()));

export function translationEntries<T>(value: unknown, validator: Validator<T>): [string, T][] {
	if (!translationMap.check(value)) return [];
	return Object.entries(value).flatMap(([rawKey, translation]): [string, T][] => {
		const key = rawKey.trim().toLowerCase();
		const fields = LANGUAGE_KEY.test(key) ? keepValidFields(translation, validator) : null;
		return fields ? [[key, fields]] : [];
	});
}

const submission = compile(
	obj(
		{
			submissionId: str({ pattern: UUID_PATTERN }),
			surveyId: str({ minLength: 1 }),
			iteration: count,
			language: opt(str({ pattern: LANGUAGE_KEY.source })),
			answers: opt(map(union([str(), arr(str())]))),
			others: opt(map(str())),
		},
		open,
	),
);

export function readSubmission(value: unknown) {
	return submission.check(value) ? value : null;
}
