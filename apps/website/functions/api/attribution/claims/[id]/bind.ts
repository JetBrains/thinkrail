import {
	type AttributionEnvironment,
	handleBindClaim,
} from "../../../../../src/attribution/server";

type FunctionContext = {
	request: Request;
	env: AttributionEnvironment;
	params: { id: string };
};

export function onRequestPost(context: FunctionContext): Promise<Response> {
	return handleBindClaim(context.request, context.env, context.params.id);
}
