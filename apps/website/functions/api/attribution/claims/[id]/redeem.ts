import {
	type AttributionEnvironment,
	handleRedeemClaim,
} from "../../../../../src/attribution/server";

type FunctionContext = {
	request: Request;
	env: AttributionEnvironment;
	params: { id: string };
};

export function onRequestPost(context: FunctionContext): Promise<Response> {
	return handleRedeemClaim(context.request, context.env, context.params.id);
}
