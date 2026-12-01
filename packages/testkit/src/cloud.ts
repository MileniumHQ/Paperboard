// Loopback stand-ins for the cloud backup providers, speaking their wire
// formats: an S3 bucket (path-style ListObjectsV2, PUT, GET, DELETE),
// Google's token endpoint plus the Drive v3 files API with resumable
// uploads, and OneDrive's and Dropbox's app folders. Each records the requests it served, so a test can assert that a
// refusal happened before any network.
import { serve, type LoopbackServer } from "./release";

export interface FakeS3 extends LoopbackServer {
	objects: Map<string, Buffer>;
	requests: Array<{ method: string; path: string; authorization: string | null }>;
	// a PUT of a key this matches answers 500, as a bucket that fails mid-backup
	refusePut: ((key: string) => boolean) | null;
}

function xmlEscape(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function fakeS3(bucket: string): FakeS3 {
	const objects = new Map<string, Buffer>();
	const requests: FakeS3["requests"] = [];
	const server = serve();
	const handler = async (req: Request): Promise<Response> => {
		const url = new URL(req.url);
		requests.push({ method: req.method, path: url.pathname + url.search, authorization: req.headers.get("authorization") });
		if (!req.headers.get("authorization")?.startsWith("AWS4-HMAC-SHA256 Credential=")) return new Response("unsigned", { status: 403 });
		const [, bucketName, ...rest] = url.pathname.split("/");
		if (bucketName !== bucket) return new Response("NoSuchBucket", { status: 404 });
		const key = decodeURIComponent(rest.join("/"));
		if (req.method === "GET" && !key && url.searchParams.get("list-type") === "2") {
			const prefix = url.searchParams.get("prefix") ?? "";
			const max = Number(url.searchParams.get("max-keys") ?? 1000);
			const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort().slice(0, max);
			const contents = keys.map((k) => `<Contents><Key>${xmlEscape(k)}</Key><Size>${objects.get(k)!.length}</Size></Contents>`).join("");
			return new Response(`<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`, { headers: { "content-type": "application/xml" } });
		}
		if (req.method === "PUT") {
			if (fake.refusePut?.(key)) return new Response("InternalError", { status: 500 });
			objects.set(key, Buffer.from(await req.arrayBuffer()));
			return new Response("");
		}
		if (req.method === "GET") {
			const body = objects.get(key);
			return body ? new Response(new Uint8Array(body)) : new Response("NoSuchKey", { status: 404 });
		}
		if (req.method === "DELETE") {
			objects.delete(key);
			return new Response(null, { status: 204 });
		}
		return new Response("unsupported", { status: 400 });
	};
	server.set(`/${bucket}/`, handler);
	// every object path goes through the same handler
	const routes = server.routes;
	const original = routes.get.bind(routes);
	routes.get = (path: string) => original(path) ?? (path.startsWith(`/${bucket}/`) ? handler : undefined);
	const fake: FakeS3 = Object.assign(server, { objects, requests, refusePut: null });
	return fake;
}

/** what a Drive upload request body says about the file; a folder create may leave out its parents */
type DriveFileMeta = Pick<DriveFile, "name" | "mimeType" | "description" | "parents" | "appProperties">;
type DriveCreateMeta = Omit<DriveFileMeta, "parents"> & Partial<Pick<DriveFile, "parents">>;

interface DriveFile {
	id: string;
	account: string;
	name: string;
	mimeType: string;
	parents: string[];
	description?: string;
	appProperties: Record<string, string>;
	content?: Buffer;
	trashed: boolean;
}

export interface FakeDrive extends LoopbackServer {
	files: Map<string, DriveFile>;
	// refresh token -> Google account
	accounts: Map<string, string>;
	requests: string[];
	endpoints: { tokenUrl: string; apiBase: string; uploadBase: string };
}

// the subset of Drive's query language the store sends
function matches(file: DriveFile, q: string): boolean {
	if (/trashed = false/.test(q) && file.trashed) return false;
	const name = /name = '([^']+)'/.exec(q);
	if (name && file.name !== name[1]) return false;
	const parent = /'([^']+)' in parents/.exec(q);
	if (parent && !file.parents.includes(parent[1]!)) return false;
	for (const m of q.matchAll(/appProperties has \{ key='([^']+)' and value='([^']+)' \}/g)) {
		if (file.appProperties[m[1]!] !== m[2]) return false;
	}
	return true;
}

export function fakeDrive(): FakeDrive {
	const files = new Map<string, DriveFile>();
	const accounts = new Map<string, string>();
	const tokens = new Map<string, string>();
	const sessions = new Map<string, Omit<DriveFile, "content">>();
	const requests: string[] = [];
	let next = 1;
	const server = serve();
	const account = (req: Request) => tokens.get((req.headers.get("authorization") ?? "").replace(/^Bearer /, ""));
	const visible = (id: string, who: string | undefined) => {
		const file = files.get(id);
		return file && file.account === who ? file : undefined;
	};
	const handler = async (req: Request): Promise<Response> => {
		const url = new URL(req.url);
		requests.push(`${req.method} ${url.pathname}${url.search}`);
		if (url.pathname === "/token") {
			const form = new URLSearchParams(await req.text());
			const who = accounts.get(form.get("refresh_token") ?? "");
			if (form.get("grant_type") !== "refresh_token" || !who) return Response.json({ error: "invalid_grant" }, { status: 400 });
			const token = `at-${next++}`;
			tokens.set(token, who);
			return Response.json({ access_token: token, expires_in: 3600 });
		}
		const who = account(req);
		if (!who) return new Response("unauthorized", { status: 401 });
		if (url.pathname === "/api/about") return Response.json({ storageQuota: { limit: "1000000000", usage: "1000" } });
		if (url.pathname === "/api/files" && req.method === "POST") {
			const meta = (await req.json()) as DriveCreateMeta;
			const id = `f${next++}`;
			files.set(id, { id, account: who, name: meta.name, mimeType: meta.mimeType, parents: meta.parents ?? [], appProperties: {}, trashed: false });
			return Response.json({ id });
		}
		if (url.pathname === "/api/files" && req.method === "GET") {
			const q = url.searchParams.get("q") ?? "";
			const found = [...files.values()].filter((f) => f.account === who && matches(f, q));
			return Response.json({ files: found.map((f) => ({ id: f.id, name: f.name, description: f.description, appProperties: f.appProperties, size: String(f.content?.length ?? 0) })) });
		}
		if (url.pathname === "/upload/files" && req.method === "POST") {
			const meta = (await req.json()) as DriveFileMeta;
			const session = `s${next++}`;
			sessions.set(session, { id: `f${next++}`, account: who, name: meta.name, mimeType: meta.mimeType, parents: meta.parents, description: meta.description, appProperties: meta.appProperties ?? {}, trashed: false });
			return new Response("", { headers: { location: `${server.url}/upload/session/${session}` } });
		}
		const fileMatch = /^\/api\/files\/([^/]+)$/.exec(url.pathname);
		if (fileMatch) {
			const file = visible(decodeURIComponent(fileMatch[1]!), who);
			if (!file) return Response.json({ error: { code: 404 } }, { status: 404 });
			if (req.method === "DELETE") {
				files.delete(file.id);
				return new Response(null, { status: 204 });
			}
			if (url.searchParams.get("alt") === "media") return new Response(new Uint8Array(file.content ?? Buffer.alloc(0)));
			return Response.json({ id: file.id, name: file.name, description: file.description, appProperties: file.appProperties, trashed: file.trashed });
		}
		return new Response("unsupported", { status: 400 });
	};
	const sessionHandler = async (req: Request): Promise<Response> => {
		const url = new URL(req.url);
		requests.push(`${req.method} ${url.pathname}`);
		const meta = sessions.get(url.pathname.split("/").pop()!);
		if (!meta || req.method !== "PUT") return new Response("no session", { status: 404 });
		files.set(meta.id, { ...meta, content: Buffer.from(await req.arrayBuffer()) });
		return Response.json({ id: meta.id });
	};
	const routes = server.routes;
	const original = routes.get.bind(routes);
	routes.get = (path: string) => original(path) ?? (path.startsWith("/upload/session/") ? sessionHandler : handler);
	return Object.assign(server, {
		files,
		accounts,
		requests,
		endpoints: { tokenUrl: `${server.url}/token`, apiBase: `${server.url}/api`, uploadBase: `${server.url}/upload` },
	});
}

/** files by account, and the tokens that reach them */
interface FakeAccounts extends LoopbackServer {
	/** account -> its files */
	files: Map<string, Map<string, Buffer>>;
	// refresh token -> account
	accounts: Map<string, string>;
	requests: string[];
	/** how many requests are told to wait first */
	busy: number;
}

function fakeAccounts(rotates: boolean) {
	const server = serve();
	const accounts = new Map<string, string>();
	const tokens = new Map<string, string>();
	const files = new Map<string, Map<string, Buffer>>();
	let next = 1;
	const fake: FakeAccounts = Object.assign(server, { files, accounts, requests: [] as string[], busy: 0 });
	const route = (handler: (req: Request, url: URL, mine: Map<string, Buffer>, who: string) => Promise<Response> | Response, open: (url: URL) => boolean) => {
		const answer = async (req: Request): Promise<Response> => {
			const url = new URL(req.url);
			fake.requests.push(`${req.method} ${url.pathname}`);
			if (url.pathname === "/token") {
				const form = new URLSearchParams(await req.text());
				const who = accounts.get(form.get("refresh_token") ?? "");
				if (form.get("grant_type") !== "refresh_token" || !who) return Response.json({ error: "invalid_grant" }, { status: 400 });
				const token = `at-${next++}`;
				tokens.set(token, who);
				const rotated = rotates ? { refresh_token: `${form.get("refresh_token")}+` } : {};
				if (rotates) accounts.set(`${form.get("refresh_token")}+`, who);
				return Response.json({ access_token: token, expires_in: 3600, ...rotated });
			}
			const who = open(url) ? "" : tokens.get((req.headers.get("authorization") ?? "").replace(/^Bearer /, ""));
			if (who === undefined) return new Response("unauthorized", { status: 401 });
			if (fake.busy > 0) {
				fake.busy--;
				return new Response("slow down", { status: 429, headers: { "retry-after": "0" } });
			}
			let mine = files.get(who);
			if (!mine) files.set(who, (mine = new Map()));
			return handler(req, url, mine, who);
		};
		const original = server.routes.get.bind(server.routes);
		server.routes.get = (path: string) => original(path) ?? answer;
	};
	return { fake, route, nextId: () => next++ };
}

export interface FakeOneDrive extends FakeAccounts {
	endpoints: { tokenUrl: string; apiBase: string };
}

/** the Microsoft Graph calls of an app's own folder, with upload sessions, two items to a page */
export function fakeOneDrive(): FakeOneDrive {
	const { fake, route, nextId } = fakeAccounts(true);
	const uploads = new Map<string, { mine: Map<string, Buffer>; name: string; total: Buffer }>();
	route(async (req, url, mine, who) => {
		const path = decodeURIComponent(url.pathname);
		const upload = /^\/upload\/(.+)$/.exec(path);
		if (upload) {
			const session = uploads.get(upload[1]!);
			const [, from, to, total] = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(req.headers.get("content-range") ?? "") ?? [];
			if (!session || req.method !== "PUT") return new Response(null, { status: 404 });
			const piece = Buffer.from(await req.arrayBuffer());
			if (Number(from) !== session.total.length || Number(to) - Number(from) + 1 !== piece.length) return new Response("out of order", { status: 416 });
			session.total = Buffer.concat([session.total, piece]);
			if (session.total.length < Number(total)) return Response.json({}, { status: 202 });
			session.mine.set(session.name, session.total);
			return Response.json({}, { status: 201 });
		}
		const download = /^\/download\/([^/]+)\/(.+)$/.exec(path);
		if (download) return new Response(new Uint8Array(fake.files.get(download[1]!)!.get(download[2]!)!));
		if (path === "/v1.0/me/drive") return Response.json({ quota: { remaining: 999 } });
		const root = /^\/v1\.0\/me\/drive\/special\/approot(?::\/(.+?))?(?::?(\/children|\/content|\/createUploadSession))?$/.exec(path);
		if (!root) return new Response("unsupported", { status: 400 });
		const [, name = "", what] = root;
		if (what === "/children") {
			const inside = [...mine.keys()].filter((file) => name === "" || file.startsWith(`${name}/`)).map((file) => file.slice(name === "" ? 0 : name.length + 1));
			if (name !== "" && inside.length === 0) return Response.json({}, { status: 404 });
			const items = [...new Set(inside.map((rest) => rest.split("/")[0]!))].map((item) =>
				inside.includes(item) ? { name: item, size: mine.get(name === "" ? item : `${name}/${item}`)!.length } : { name: item, size: 0, folder: {} });
			const skip = Number(url.searchParams.get("skip") ?? 0);
			const more = new URL(url);
			more.searchParams.set("skip", String(skip + 2));
			return Response.json({ value: items.slice(skip, skip + 2), ...(items.length > skip + 2 ? { "@odata.nextLink": more.toString() } : {}) });
		}
		if (what === "/createUploadSession") {
			const id = `u${nextId()}`;
			uploads.set(id, { mine, name, total: Buffer.alloc(0) });
			return Response.json({ uploadUrl: `${fake.url}/upload/${id}` });
		}
		if (what === "/content" && req.method === "PUT") {
			mine.set(name, Buffer.from(await req.arrayBuffer()));
			return Response.json({}, { status: 201 });
		}
		if (what === "/content") return mine.has(name) ? new Response(null, { status: 302, headers: { location: `${fake.url}/download/${who}/${name}` } }) : Response.json({}, { status: 404 });
		if (req.method === "DELETE") return new Response(null, { status: mine.delete(name) ? 204 : 404 });
		return Response.json({ id: "approot", parentReference: { driveId: `drive-${who}` } });
	}, (url) => /^\/(upload|download)\//.test(url.pathname));
	return Object.assign(fake, { endpoints: { tokenUrl: `${fake.url}/token`, apiBase: `${fake.url}/v1.0` } });
}

export interface FakeDropbox extends FakeAccounts {
	endpoints: { tokenUrl: string; apiBase: string; contentBase: string };
}

/** the Dropbox calls of an app's own folder, with upload sessions, two entries to a page */
export function fakeDropbox(): FakeDropbox {
	const { fake, route, nextId } = fakeAccounts(false);
	const sessions = new Map<string, Buffer>();
	const cursors = new Map<string, unknown[]>();
	const missing = () => Response.json({ error_summary: "path/not_found/..", error: {} }, { status: 409 });
	const page = (entries: unknown[]) => {
		const cursor = `c${nextId()}`;
		cursors.set(cursor, entries.slice(2));
		return Response.json({ entries: entries.slice(0, 2), cursor, has_more: entries.length > 2 });
	};
	route(async (req, url, mine, who) => {
		const call = url.pathname.replace(/^\/(api|content)/, "");
		const arg = JSON.parse(url.pathname.startsWith("/content/") ? req.headers.get("dropbox-api-arg")! : (await req.text()) || "null");
		const bytes = async () => Buffer.from(await req.arrayBuffer());
		switch (call) {
			case "/users/get_current_account": return Response.json({ account_id: `dbid:${who}` });
			case "/users/get_space_usage": return Response.json({ used: 1, allocation: { ".tag": "individual", allocated: 1000 } });
			case "/files/list_folder": {
				const inside = [...mine].filter(([name]) => arg.path === "" || `/${name}`.startsWith(`${arg.path}/`));
				if (arg.path !== "" && inside.length === 0) return missing();
				return page(inside.flatMap(([name, content]) => [{ ".tag": "folder", path_display: `/${name.split("/")[0]}` }, { ".tag": "file", path_display: `/${name}`, size: content.length }]));
			}
			case "/files/list_folder/continue": return page(cursors.get(arg.cursor)!);
			case "/files/delete_v2": return mine.delete(arg.path.slice(1)) ? Response.json({}) : Response.json({ error_summary: "path_lookup/not_found/." }, { status: 409 });
			case "/files/download": return mine.has(arg.path.slice(1)) ? new Response(new Uint8Array(mine.get(arg.path.slice(1))!)) : missing();
			case "/files/upload": mine.set(arg.path.slice(1), await bytes()); return Response.json({});
			case "/files/upload_session/start": {
				const session_id = `s${nextId()}`;
				sessions.set(session_id, await bytes());
				return Response.json({ session_id });
			}
			case "/files/upload_session/append_v2":
			case "/files/upload_session/finish": {
				const before = sessions.get(arg.cursor.session_id);
				if (before?.length !== arg.cursor.offset) return Response.json({ error_summary: "incorrect_offset" }, { status: 409 });
				const whole = Buffer.concat([before!, await bytes()]);
				sessions.set(arg.cursor.session_id, whole);
				if (call.endsWith("finish")) mine.set(arg.commit.path.slice(1), whole);
				return Response.json({});
			}
		}
		return new Response("unsupported", { status: 400 });
	}, () => false);
	return Object.assign(fake, { endpoints: { tokenUrl: `${fake.url}/token`, apiBase: `${fake.url}/api`, contentBase: `${fake.url}/content` } });
}
