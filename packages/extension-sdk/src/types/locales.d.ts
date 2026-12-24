export type Translator = (key: string, options?: Record<string, unknown>) => string;

export type MessageKey = string;

export declare function useT(): Translator;
export declare function localeOf(t: Translator): string;
