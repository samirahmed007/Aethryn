import { addLog, ensureSeed } from "./store";

export const json = (data: unknown, status = 200) => Response.json(data, { status });
export const bad = (message: string, status = 400) => Response.json({ error: message }, { status });

export function wrap<P = Record<string, string>>(fn: (req: Request, params: P) => Promise<Response>) {
  return async (req: Request, ctx: { params: Promise<P> }): Promise<Response> => {
    try {
      await ensureSeed();
      const params = (ctx?.params ? await ctx.params : {}) as P;
      return await fn(req, params);
    } catch (e) {
      const msg = (e as Error).message ?? String(e);
      const url = new URL(req.url);
      await addLog("error", "api", `${req.method} ${url.pathname} failed: ${msg}`, { stack: (e as Error).stack?.split("\n").slice(0, 4).join("\n") });
      return bad(msg, 500);
    }
  };
}

export const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "item";
