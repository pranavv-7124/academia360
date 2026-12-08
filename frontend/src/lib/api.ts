export const DEMO = import.meta.env.VITE_DEMO === "1";
const TOKEN_KEY = "a360.token";

export class ApiError extends Error {
  status: number;
  /** Structured detail from the server, e.g. a verification report. */
  data: any;
  constructor(status: number, message: string, data?: unknown) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export const tokenStore = {
  get: () => {
    try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
  },
  set: (t: string | null) => {
    try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch { /* storage unavailable */ }
  },
};

function messageFrom(body: unknown, status: number): string {
  const d = (body as { detail?: unknown })?.detail;
  if (typeof d === "string") return d;
  if (d && typeof d === "object" && !Array.isArray(d) && typeof (d as { message?: unknown }).message === "string") return (d as { message: string }).message;
  if (Array.isArray(d) && d.length) {
    const first = d[0] as { msg?: string; loc?: string[] };
    const field = first.loc?.slice(-1)[0];
    const msg = (first.msg || "Invalid input").replace(/^Value error, /, "");
    return field && field !== "body" ? `${field.replace(/_/g, " ")}: ${msg}` : msg;
  }
  if (status === 0) return "Can't reach the server. Check your connection and try again.";
  return `Request failed (${status})`;
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; form?: FormData; signal?: AbortSignal } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  const token = tokenStore.get();
  if (token) headers.Authorization = `Bearer ${token}`;
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  let res: Response;
  try {
    res = await fetch(path, { method: opts.method || (body ? "POST" : "GET"), headers, body, signal: opts.signal });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError(0, messageFrom(null, 0));
  }
  const ct = res.headers.get("content-type") || "";
  const data = ct.includes("application/json") ? await res.json() : await res.text();
  if (!res.ok) {
    if (res.status === 401 && token) {
      tokenStore.set(null);
      window.dispatchEvent(new Event("a360:logout"));
    }
    throw new ApiError(res.status, messageFrom(data, res.status), (data as { detail?: unknown })?.detail);
  }
  return data as T;
}

/** Upload with progress (fetch has no upload progress). */
export function uploadWithProgress<T = any>(path: string, form: FormData, onProgress: (pct: number) => void): Promise<T> {
  if (DEMO) {
    // The demo server runs in this tab; simulate upload progress, then call it.
    return (async () => {
      for (const p of [15, 40, 70, 95]) { onProgress(p); await new Promise((r) => setTimeout(r, 120)); }
      return api<T>(path, { form });
    })();
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", path);
    const token = tokenStore.get();
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      let data: unknown = null;
      try { data = JSON.parse(xhr.responseText); } catch { data = xhr.responseText; }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
      else reject(new ApiError(xhr.status, messageFrom(data, xhr.status)));
    };
    xhr.onerror = () => reject(new ApiError(0, messageFrom(null, 0)));
    xhr.send(form);
  });
}

/** Download an authenticated file (receipts, reports). */
export async function download(path: string, fallbackName: string) {
  const token = tokenStore.get();
  const res = await fetch(path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) {
    let msg = `Download failed (${res.status})`;
    try { msg = messageFrom(await res.json(), res.status); } catch { /* not json */ }
    throw new ApiError(res.status, msg);
  }
  const blob = await res.blob();
  const cd = res.headers.get("content-disposition") || "";
  const name = /filename="?([^"]+)"?/.exec(cd)?.[1] || fallbackName;
  const host = (window as any).claude;
  if (DEMO && host?.use) {
    // Inside a claude.ai artifact, downloads go through the platform's save prompt.
    const dl = await host.use("downloads");
    if (dl) {
      try { await dl.save({ filename: name, data: blob }); }
      catch (e: any) { if (e?.code !== "declined") throw new ApiError(0, e?.message || "The file could not be saved here."); }
      return;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
