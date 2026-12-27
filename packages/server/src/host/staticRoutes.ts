import { join, normalize } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";

const ASSETS_DIR = "assets";
const HASHED_NAME = /-(?=[\w-]*[A-Z\d])[\w-]{8}\.\w+$/;
const IMMUTABLE = "public, max-age=31536000, immutable";
const COMPRESSIBLE = /^(?:text\/|application\/json|image\/svg\+xml|font\/ttf)/;

const gzipAsync = promisify(gzip);
const compressed = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();

function acceptsGzip(req: Request): boolean {
	return (req.headers.get("Accept-Encoding") ?? "").split(",").some((entry) => {
		const [coding, ...params] = entry.split(";").map((part) => part.trim().toLowerCase());
		return coding === "gzip" && !params.some((param) => /^q=0(?:\.0*)?$/.test(param));
	});
}

async function compress(path: string): Promise<Uint8Array<ArrayBuffer>> {
	return new Uint8Array(await gzipAsync(await Bun.file(path).bytes()));
}

function compressOnce(path: string): Promise<Uint8Array<ArrayBuffer>> {
	const known = compressed.get(path);
	if (known) return known;
	const pending = compress(path);
	compressed.set(path, pending);
	pending.catch(() => compressed.delete(path));
	return pending;
}

async function serveAsset(req: Request, path: string): Promise<Response> {
	const file = Bun.file(path);
	const headers: Record<string, string> = { "Cache-Control": IMMUTABLE };
	if (!COMPRESSIBLE.test(file.type)) return new Response(file, { headers });
	headers.Vary = "Accept-Encoding";
	if (!acceptsGzip(req)) return new Response(file, { headers });
	return new Response(await compressOnce(path), {
		headers: { ...headers, "Content-Type": file.type, "Content-Encoding": "gzip" },
	});
}

export async function serveStatic(
	req: Request,
	pathname: string,
	staticDir: string,
): Promise<Response> {
	const safe = normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, "");
	const requested = safe === "/" || safe === "" ? "index.html" : safe;
	const path = join(staticDir, requested);
	if (await Bun.file(path).exists()) {
		if (path.startsWith(join(staticDir, ASSETS_DIR, "/")) && HASHED_NAME.test(path)) {
			return serveAsset(req, path);
		}
		return new Response(Bun.file(path), { headers: { "Cache-Control": "no-cache" } });
	}
	const index = Bun.file(join(staticDir, "index.html"));
	if (await index.exists()) {
		return new Response(index, { headers: { "Cache-Control": "no-cache" } });
	}
	return new Response("not found", { status: 404 });
}
