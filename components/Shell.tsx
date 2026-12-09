"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

type EntryInput =
  | { kind: "input"; prompt: string; text: string }
  | { kind: "output"; text: string; ok: boolean }
  | { kind: "system"; text: string };

type Entry = EntryInput & { id: number };

interface Connection {
  db: string;
  display: string;
  serverVersion: string;
}

const HISTORY_KEY = "msh:history";
const HISTORY_MAX = 200;

function loadHistory(): string[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string").slice(-HISTORY_MAX) : [];
  } catch {
    return [];
  }
}

function saveHistory(history: string[]): void {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(-HISTORY_MAX)));
  } catch {
    return;
  }
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw Object.assign(new Error(data.error ?? `Request failed (${res.status})`), { status: res.status });
  return data;
}

export function Shell() {
  const [uri, setUri] = useState("");
  const [showUri, setShowUri] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [connection, setConnection] = useState<Connection | null>(null);
  const [db, setDb] = useState("test");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [command, setCommand] = useState("");
  const [running, setRunning] = useState(false);

  const nextId = useRef(0);
  const history = useRef<string[]>([]);
  const historyIndex = useRef(-1);
  const draft = useRef("");
  const outputRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    history.current = loadHistory();
    const controller = new AbortController();
    fetch("/api/session", { credentials: "same-origin", signal: controller.signal })
      .then((res) => res.json() as Promise<{ connected: boolean } & Partial<Connection>>)
      .then((data) => {
        if (!data.connected || !data.display || !data.db || !data.serverVersion) return;
        setConnection({ db: data.db, display: data.display, serverVersion: data.serverVersion });
        setDb(data.db);
        setEntries([{ id: nextId.current++, kind: "system", text: `Reconnected to ${data.display}\nMongoDB ${data.serverVersion} · type "help" for commands` }]);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  useLayoutEffect(() => {
    const el = outputRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries, running]);

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [command]);

  const push = useCallback((entry: EntryInput) => {
    setEntries((prev) => [...prev, { ...entry, id: nextId.current++ }]);
  }, []);

  const connect = async (e: FormEvent) => {
    e.preventDefault();
    setConnecting(true);
    setConnectError(null);
    try {
      const result = await post<Connection>("/api/connect", { uri });
      setConnection(result);
      setDb(result.db);
      setUri("");
      setEntries([]);
      push({ kind: "system", text: `Connected to ${result.display}\nMongoDB ${result.serverVersion} · type "help" for commands` });
      requestAnimationFrame(() => inputRef.current?.focus());
    } catch (err) {
      setConnectError((err as Error).message);
    } finally {
      setConnecting(false);
    }
  };

  const disconnect = async () => {
    await post("/api/disconnect", {}).catch(() => undefined);
    setConnection(null);
    setEntries([]);
  };

  const run = async (raw: string) => {
    const text = raw.trim();
    if (!text || running) return;

    if (history.current[history.current.length - 1] !== text) {
      history.current = [...history.current, text].slice(-HISTORY_MAX);
      saveHistory(history.current);
    }
    historyIndex.current = -1;
    draft.current = "";
    setCommand("");

    if (text === "cls" || text === "clear") {
      setEntries([]);
      return;
    }

    push({ kind: "input", prompt: `${db}>`, text });
    setRunning(true);
    try {
      const result = await post<{ ok: boolean; output: string; db: string }>("/api/exec", { command: text });
      setDb(result.db);
      if (result.output) push({ kind: "output", text: result.output, ok: result.ok });
    } catch (err) {
      const status = (err as { status?: number }).status;
      push({ kind: "output", text: (err as Error).message, ok: false });
      if (status === 401) setConnection(null);
    } finally {
      setRunning(false);
    }
  };

  useEffect(() => {
    if (!running && connection) inputRef.current?.focus();
  }, [running, connection]);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void run(command);
      return;
    }
    if (e.key === "l" && e.ctrlKey) {
      e.preventDefault();
      setEntries([]);
      return;
    }
    const atFirstLine = !el.value.slice(0, el.selectionStart).includes("\n");
    const atLastLine = !el.value.slice(el.selectionEnd).includes("\n");
    if (e.key === "ArrowUp" && atFirstLine && history.current.length > 0) {
      e.preventDefault();
      if (historyIndex.current === -1) {
        draft.current = command;
        historyIndex.current = history.current.length - 1;
      } else if (historyIndex.current > 0) {
        historyIndex.current -= 1;
      }
      setCommand(history.current[historyIndex.current]);
    } else if (e.key === "ArrowDown" && atLastLine && historyIndex.current !== -1) {
      e.preventDefault();
      if (historyIndex.current < history.current.length - 1) {
        historyIndex.current += 1;
        setCommand(history.current[historyIndex.current]);
      } else {
        historyIndex.current = -1;
        setCommand(draft.current);
      }
    }
  };

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-[1280px] flex-col px-4 py-5 sm:px-8 sm:py-8">
      <header className="flex items-center justify-between gap-4">
        <div className="flex items-baseline gap-2">
          <span className="text-[18px] font-semibold tracking-[-0.02em]">mongosh</span>
          <span className="font-mono text-[13px] text-muted-foreground">mongodb.mursal.dev</span>
        </div>
        {connection ? (
          <span className="inline-flex h-[22px] items-center gap-1.5 rounded-full bg-success/10 px-2.5 text-[12px] font-medium text-success">
            <span className="size-1.5 rounded-full bg-success" aria-hidden />
            Connected
          </span>
        ) : (
          <span className="inline-flex h-[22px] items-center gap-1.5 rounded-full bg-muted px-2.5 text-[12px] font-medium text-muted-foreground">
            <span className="size-1.5 rounded-full bg-muted-foreground" aria-hidden />
            Not connected
          </span>
        )}
      </header>

      {connection ? (
        <section className="mt-6 flex min-h-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-t-[12px] border border-border bg-card px-4 py-3">
            <div className="min-w-0">
              <p className="truncate font-mono text-[13px] text-card-foreground" title={connection.display}>
                {connection.display}
              </p>
              <p className="text-[12px] text-muted-foreground tabular-nums">MongoDB {connection.serverVersion}</p>
            </div>
            <button
              type="button"
              onClick={disconnect}
              className="h-[30px] rounded-full border border-input px-3.5 text-[13px] font-medium transition-colors duration-150 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              Disconnect
            </button>
          </div>

          <div
            className="flex min-h-[420px] flex-1 flex-col rounded-b-[12px] border border-t-0 border-border bg-terminal text-terminal-foreground"
            onClick={(e) => {
              if (window.getSelection()?.toString()) return;
              if (e.target === e.currentTarget || (e.target as HTMLElement).dataset.terminal) inputRef.current?.focus();
            }}
          >
            <div
              ref={outputRef}
              data-terminal="1"
              role="log"
              aria-live="polite"
              className="h-[calc(100dvh-280px)] min-h-[340px] overflow-y-auto px-4 pt-4 font-mono text-[13px] leading-[1.6]"
            >
              {entries.map((entry) => {
                if (entry.kind === "input") {
                  return (
                    <div key={entry.id} className="flex gap-2 whitespace-pre-wrap break-words">
                      <span className="shrink-0 text-accent-foreground">{entry.prompt}</span>
                      <span>{entry.text}</span>
                    </div>
                  );
                }
                if (entry.kind === "system") {
                  return (
                    <pre key={entry.id} className="mb-3 whitespace-pre-wrap break-words font-mono text-muted-foreground">
                      {entry.text}
                    </pre>
                  );
                }
                return (
                  <pre
                    key={entry.id}
                    className={`mb-2 whitespace-pre-wrap break-words font-mono ${entry.ok ? "" : "text-destructive"}`}
                  >
                    {entry.text}
                  </pre>
                );
              })}
              {running && <div className="text-muted-foreground">running…</div>}
            </div>

            <form
              className="flex items-start gap-2 border-t border-border/60 px-4 py-3 font-mono text-[13px] leading-[1.6]"
              onSubmit={(e) => {
                e.preventDefault();
                void run(command);
              }}
            >
              <label htmlFor="command" className="shrink-0 pt-px text-accent-foreground">
                {db}&gt;
              </label>
              <textarea
                id="command"
                ref={inputRef}
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                onKeyDown={onKeyDown}
                rows={1}
                spellCheck={false}
                autoCapitalize="off"
                autoComplete="off"
                autoCorrect="off"
                readOnly={running}
                aria-busy={running}
                aria-label="Shell command"
                placeholder={entries.length <= 1 ? "db.collection.find({})" : undefined}
                className="min-h-[21px] w-full resize-none bg-transparent text-terminal-foreground outline-none placeholder:text-muted-foreground/60 read-only:opacity-70"
              />
            </form>
          </div>
          <p className="mt-3 text-[12px] text-muted-foreground">
            Enter to run · Shift+Enter for a new line · ↑/↓ history · Ctrl+L clears
          </p>
        </section>
      ) : (
        <section className="mx-auto mt-16 w-full max-w-[640px] sm:mt-24">
          <h1 className="text-[40px] font-light leading-[1.1] tracking-[-0.035em] sm:text-[48px]">
            MongoDB shell in your browser
          </h1>
          <p className="mt-4 max-w-[60ch] text-[15px] leading-[1.55] text-muted-foreground">
            Paste a connection string and run mongosh-style commands: queries, aggregations, writes and indexes.
          </p>

          <form onSubmit={connect} className="mt-8 rounded-[12px] border border-border bg-card p-6 shadow-sm">
            <label htmlFor="uri" className="text-[14px] font-medium">
              Connection string
            </label>
            <div className="mt-2 flex flex-col gap-3 sm:flex-row">
              <div className="relative flex-1">
                <input
                  id="uri"
                  type={showUri ? "text" : "password"}
                  value={uri}
                  onChange={(e) => setUri(e.target.value)}
                  placeholder="mongodb+srv://user:password@cluster.example.net/mydb"
                  autoComplete="off"
                  spellCheck={false}
                  required
                  aria-invalid={connectError ? true : undefined}
                  aria-describedby={connectError ? "uri-error" : "uri-help"}
                  className="h-[38px] w-full rounded-[6px] border border-input bg-background pl-3 pr-16 font-mono text-[13px] outline-none transition-colors duration-150 placeholder:text-muted-foreground/70 focus:border-primary focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:ring-offset-card aria-[invalid]:border-destructive"
                />
                <button
                  type="button"
                  onClick={() => setShowUri((v) => !v)}
                  className="absolute right-1.5 top-1/2 h-[26px] -translate-y-1/2 rounded-full px-2.5 text-[12px] font-medium text-accent-foreground transition-colors duration-150 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {showUri ? "Hide" : "Show"}
                </button>
              </div>
              <button
                type="submit"
                disabled={connecting}
                className="h-[38px] rounded-full bg-primary px-5 text-[14px] font-medium text-primary-foreground transition-colors duration-150 hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:opacity-60"
              >
                {connecting ? "Connecting…" : "Connect"}
              </button>
            </div>
            {connectError ? (
              <p id="uri-error" role="alert" className="mt-3 text-[13px] text-destructive">
                {connectError}
              </p>
            ) : (
              <p id="uri-help" className="mt-3 text-[13px] leading-[1.5] text-muted-foreground">
                Your connection string goes to this server over HTTPS and is used only for this session. It is never stored
                or logged.
              </p>
            )}
          </form>

          <div className="mt-6 grid gap-4 text-[13px] leading-[1.55] text-muted-foreground sm:grid-cols-2">
            <div className="rounded-[12px] border border-border p-4">
              <p className="font-medium text-foreground">Using MongoDB Atlas?</p>
              <p className="mt-1">
                This server has no fixed IP, so allow access from anywhere (0.0.0.0/0) in Network Access, or use a
                dedicated low-privilege user.
              </p>
            </div>
            <div className="rounded-[12px] border border-border p-4">
              <p className="font-medium text-foreground">What runs</p>
              <p className="mt-1">
                Commands are parsed, not executed as JavaScript. Shell syntax like ObjectId(), ISODate() and /regex/ works.
              </p>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
