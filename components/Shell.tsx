"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

type EntryInput =
  | { kind: "input"; prompt: string; text: string }
  | { kind: "output"; text: string; ok: boolean }
  | { kind: "system"; text: string };

type Entry = EntryInput & { id: number };

interface ServerInfo {
  db: string;
  serverVersion: string;
  host: string;
}

type Status = "loading" | "ready" | "error";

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

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { credentials: "same-origin", ...init });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}

export function Shell() {
  const [status, setStatus] = useState<Status>("loading");
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [db, setDb] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [command, setCommand] = useState("");
  const [running, setRunning] = useState(false);

  const nextId = useRef(0);
  const more = useRef<string | null>(null);
  const history = useRef<string[]>([]);
  const historyIndex = useRef(-1);
  const draft = useRef("");
  const outputRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const push = useCallback((entry: EntryInput) => {
    setEntries((prev) => [...prev, { ...entry, id: nextId.current++ }]);
  }, []);

  const loadInfo = useCallback(async () => {
    setStatus("loading");
    try {
      const data = await request<ServerInfo>("/api/info");
      setInfo(data);
      setDb(data.db);
      setStatus("ready");
      setEntries([{ id: nextId.current++, kind: "system", text: `Connected to ${data.host}\nMongoDB ${data.serverVersion} · type "help" for commands` }]);
    } catch (err) {
      setStatus("error");
      setEntries([{ id: nextId.current++, kind: "output", ok: false, text: (err as Error).message }]);
    }
  }, []);

  useEffect(() => {
    history.current = loadHistory();
    void loadInfo();
  }, [loadInfo]);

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

  useEffect(() => {
    if (!running && status === "ready") inputRef.current?.focus();
  }, [running, status]);

  const run = async (raw: string) => {
    const text = raw.trim();
    if (!text || running || status !== "ready") return;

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
      const result = await request<{ ok: boolean; output: string; db: string; more: string | null }>("/api/exec", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: text, db, more: more.current }),
      });
      setDb(result.db);
      more.current = result.more;
      if (result.output) push({ kind: "output", text: result.output, ok: result.ok });
    } catch (err) {
      push({ kind: "output", text: (err as Error).message, ok: false });
    } finally {
      setRunning(false);
    }
  };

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

  const badge =
    status === "ready"
      ? { label: "Connected", className: "bg-success/10 text-success", dot: "bg-success" }
      : status === "loading"
        ? { label: "Connecting…", className: "bg-muted text-muted-foreground", dot: "bg-muted-foreground" }
        : { label: "Unavailable", className: "bg-destructive/10 text-destructive", dot: "bg-destructive" };

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-[1280px] flex-col px-4 py-5 sm:px-8 sm:py-8">
      <header className="flex items-center justify-between gap-4">
        <div className="flex items-baseline gap-2">
          <h1 className="text-[18px] font-semibold tracking-[-0.02em]">mongosh</h1>
          <span className="font-mono text-[13px] text-muted-foreground">mongodb.mursal.dev</span>
        </div>
        <span className={`inline-flex h-[22px] items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium ${badge.className}`}>
          <span className={`size-1.5 rounded-full ${badge.dot}`} aria-hidden />
          {badge.label}
        </span>
      </header>

      <section className="mt-6 flex min-h-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-t-[12px] border border-border bg-card px-4 py-3">
          <div className="min-w-0">
            <p className="truncate font-mono text-[13px] text-card-foreground">{info ? `database: ${db}` : "database: …"}</p>
            <p className="text-[12px] text-muted-foreground tabular-nums">{info ? `MongoDB ${info.serverVersion}` : " "}</p>
          </div>
          {status === "error" && (
            <button
              type="button"
              onClick={() => void loadInfo()}
              className="h-[30px] rounded-full border border-input px-3.5 text-[13px] font-medium transition-colors duration-150 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              Retry
            </button>
          )}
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
            className="h-[calc(100dvh-260px)] min-h-[340px] overflow-y-auto px-4 pt-4 font-mono text-[13px] leading-[1.6]"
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
                <pre key={entry.id} className={`mb-2 whitespace-pre-wrap break-words font-mono ${entry.ok ? "" : "text-destructive"}`}>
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
              {db || "…"}&gt;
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
              readOnly={running || status !== "ready"}
              aria-busy={running}
              aria-label="Shell command"
              placeholder={entries.length <= 1 && status === "ready" ? "db.collection.find({})" : undefined}
              className="min-h-[21px] w-full resize-none bg-transparent text-terminal-foreground outline-none placeholder:text-muted-foreground/60 read-only:opacity-70"
            />
          </form>
        </div>
        <p className="mt-3 text-[12px] text-muted-foreground">
          Enter to run · Shift+Enter for a new line · ↑/↓ history · Ctrl+L clears · type &quot;help&quot; for commands
        </p>
      </section>
    </div>
  );
}
