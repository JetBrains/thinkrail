import {
	type AttributionEnvironment,
	handleClaimStatus,
} from "../../../../../src/attribution/server";

type FunctionContext = {
	request: Request;
	env: AttributionEnvironment;
	params: { id: string };
};

export function onRequestPost(context: FunctionContext): Promise<Response> {
	return handleClaimStatus(context.request, context.env, context.params.id);
}
