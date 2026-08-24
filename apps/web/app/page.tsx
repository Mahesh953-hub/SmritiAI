"use client";

import { Activity, Brain, Copy, Database, Gauge, RefreshCcw, Settings, TerminalSquare, Wrench } from "lucide-react";
import { useState, useRef, useEffect } from "react";
import type { FormEvent, ReactNode } from "react";

interface Message {
  role: "user" | "assistant";
  content: string;
  tokens?: number;
  activeSkills?: string[];
  isError?: boolean;
}

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8787";

const initialSkills = [
  { label: "skill:concise-responder" },
  { label: "skill:code-assistant" },
  { label: "skill:web-search" },
  { label: "skill:memory-manager" },
  { label: "skill:task-decomposer" }
];

export default function HomePage() {
  const [messages, setMessages] = useState<Message[]>([
    {
      role: "assistant",
      content: "The runtime shell is ready. Configure auth, storage, and an engine tier to begin executing real agent queries."
    }
  ]);
  const [inputValue, setInputValue] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [activeSkills, setActiveSkills] = useState<string[]>(["skill:concise-responder"]);
  const [retrievedCount, setRetrievedCount] = useState(0);
  const [writtenCount, setWrittenCount] = useState(0);
  const [toolCalls, setToolCalls] = useState<Array<{ name: string; input?: unknown; latencyMs?: number }>>([]);
  const [pipelineTrace] = useState<string[]>([
    "InputProcessor",
    "MemoryRetriever",
    "SkillResolver",
    "TokenBudgetManager",
    "PromptAssembler",
    "ModelRouter",
    "ToolCallInterceptor",
    "ResponseProcessor",
    "MemoryWriter",
    "AuditLogger"
  ]);
  const [tokenBudget, setTokenBudget] = useState({
    total: 8192,
    system: 0,
    memory: 0,
    skills: 0,
    message: 0,
    reserved: 1024
  });

  const conversationEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    conversationEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleCopy = (text: string) => {
    navigator.clipboard.writeText(text);
  };

  const handleRegenerate = () => {
    if (messages.length > 1) {
      const userMsgs = messages.filter((m) => m.role === "user");
      const lastUserMsg = userMsgs[userMsgs.length - 1];
      if (lastUserMsg) {
        submitQuery(lastUserMsg.content);
      }
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (inputValue.trim().length === 0 || isStreaming) return;
    const query = inputValue;
    setInputValue("");
    submitQuery(query);
  };

  const submitQuery = async (query: string) => {
    setIsStreaming(true);
    setRetrievedCount(0);
    setWrittenCount(0);
    setToolCalls([]);

    // Add user message
    setMessages((prev) => [...prev, { role: "user", content: query }]);

    try {
      const res = await fetch(`${API_BASE_URL}/api/agent/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: query })
      });

      if (!res.ok || !res.body) {
        throw new Error("Failed to start agent query stream.");
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      // Add placeholder assistant message
      setMessages((prev) => [...prev, { role: "assistant", content: "" }]);

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop() ?? "";

        for (const part of parts) {
          if (part.trim().length === 0) continue;

          const eventMatch = part.match(/^event:\s*(\w+)/m);
          const dataMatch = part.match(/^data:\s*(.+)$/m);

          if (eventMatch && eventMatch[1] && dataMatch && dataMatch[1]) {
            const eventType = eventMatch[1];
            const dataText = dataMatch[1];
            const data = JSON.parse(dataText);

            if (eventType === "token") {
              setMessages((prev) => {
                const next = [...prev];
                const last = next[next.length - 1];
                if (last && last.role === "assistant") {
                  next[next.length - 1] = { ...last, content: last.content + data.text };
                }
                return next;
              });
            } else if (eventType === "token_budget") {
              setTokenBudget(data);
            } else if (eventType === "skills_resolved") {
              setActiveSkills(data.active);
            } else if (eventType === "memory_retrieved") {
              setRetrievedCount(data.count);
            } else if (eventType === "memory_written") {
              setWrittenCount(data.count);
            } else if (eventType === "tool_call_start") {
              setToolCalls((prev) => [...prev, { name: data.toolName, input: data.input }]);
            } else if (eventType === "tool_call_end") {
              setToolCalls((prev) =>
                prev.map((tc) =>
                  tc.name === data.toolName && tc.latencyMs === undefined
                    ? { ...tc, latencyMs: data.latencyMs }
                    : tc
                )
              );
            }
          }
        }
      }
    } catch (err) {
      const errorMessage = `Error executing query: ${String(err)}`;
      setMessages((prev) => {
        const next = [...prev];
        const last = next[next.length - 1];
        if (last && last.role === "assistant" && last.content.length === 0) {
          next[next.length - 1] = { role: "assistant", content: errorMessage, isError: true };
          return next;
        }
        return [...next, { role: "assistant", content: errorMessage, isError: true }];
      });
    } finally {
      setIsStreaming(false);
    }
  };

  const totalUsedTokens = tokenBudget.system + tokenBudget.memory + tokenBudget.skills + tokenBudget.message;
  const budgetUsagePercent = Math.min(100, Math.round((totalUsedTokens / tokenBudget.total) * 100));

  return (
    <main className="shell">
      <header className="topbar">
        <div className="brand">
          <TerminalSquare aria-hidden="true" size={22} />
          <span>SMRITI</span>
          <span className="status">online</span>
        </div>
        <div className="top-actions">
          <span className="tier">Balanced</span>
          <button className="icon-button" type="button" aria-label="Settings">
            <Settings size={18} />
          </button>
        </div>
      </header>

      <section className="workspace" aria-label="Agent workspace">
        <section className="conversation" aria-label="Conversation">
          <div className="boot">
            <div className="boot-line">Smriti runtime initialized.</div>
            <div className="boot-line muted">Memory online. Database models ready.</div>
            <div className="boot-line muted">SSE query stream connected.</div>
          </div>

          <div style={{ display: "grid", gap: "16px" }}>
            {messages.map((message, idx) => (
              <article
                key={idx}
                className={`message ${message.role}${message.isError ? " error" : ""}`}
                role={message.isError ? "alert" : undefined}
              >
                <div className="message-meta">
                  <span>{message.role === "user" ? "User" : "Smriti"}</span>
                  {message.role === "assistant" && (
                    <span>{message.content.length} chars</span>
                  )}
                </div>
                <p style={{ whiteSpace: "pre-wrap" }}>{message.content}</p>
                {message.role === "assistant" && (
                  <div className="message-actions">
                    <button
                      className="icon-button"
                      type="button"
                      aria-label="Copy response"
                      onClick={() => handleCopy(message.content)}
                    >
                      <Copy size={16} />
                    </button>
                    <button
                      className="icon-button"
                      type="button"
                      aria-label="Regenerate response"
                      onClick={handleRegenerate}
                    >
                      <RefreshCcw size={16} />
                    </button>
                  </div>
                )}
              </article>
            ))}
            <div ref={conversationEndRef} />
          </div>
        </section>

        <aside className="stats" aria-label="Agent stats">
          <Panel title="Token Budget" icon={<Gauge size={18} />}>
            <div className="meter" aria-label={`${totalUsedTokens} of ${tokenBudget.total} tokens used`}>
              <span style={{ width: `${budgetUsagePercent}%` }} />
            </div>
            <div className="split">
              <span>{totalUsedTokens} / {tokenBudget.total}</span>
              <span>reserved {tokenBudget.reserved}</span>
            </div>
          </Panel>

          <Panel title="Active Skills" icon={<Activity size={18} />}>
            <ul className="skill-list">
              {initialSkills.map((skill) => {
                const isActive = activeSkills.includes(skill.label);
                return (
                  <li key={skill.label}>
                    <span className={isActive ? "dot active" : "dot"} />
                    {skill.label.replace("skill:", "")}
                  </li>
                );
              })}
            </ul>
          </Panel>

          <Panel title="Memory" icon={<Brain size={18} />}>
            <div className="split">
              <span>Retrieved</span>
              <strong>{retrievedCount} chunks</strong>
            </div>
            <div className="split">
              <span>Written</span>
              <strong>{writtenCount} chunks</strong>
            </div>
          </Panel>

          <Panel title="Last Tool Calls" icon={<Wrench size={18} />}>
            {toolCalls.length === 0 ? (
              <p className="empty">No tool calls yet.</p>
            ) : (
              <ul className="skill-list">
                {toolCalls.map((tc, idx) => (
                  <li key={idx} style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>{tc.name}</span>
                    <strong style={{ color: "var(--accent)" }}>{tc.latencyMs ? `${tc.latencyMs}ms` : "running..."}</strong>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Pipeline Trace" icon={<Database size={18} />}>
            <ol className="trace">
              {pipelineTrace.map((stage, idx) => (
                <li key={idx}>{stage}</li>
              ))}
            </ol>
          </Panel>
        </aside>
      </section>

      <form className="composer" onSubmit={handleSubmit}>
        <textarea
          aria-label="Message Smriti"
          placeholder="Message Smriti..."
          rows={2}
          value={inputValue}
          onChange={(e) => setInputValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              handleSubmit(e);
            }
          }}
        />
        <button type="submit" disabled={isStreaming}>
          {isStreaming ? "..." : "Send"}
        </button>
      </form>
    </main>
  );
}

function Panel({ title, icon, children }: Readonly<{ title: string; icon: ReactNode; children: ReactNode }>) {
  return (
    <section className="panel">
      <h2>
        {icon}
        {title}
      </h2>
      {children}
    </section>
  );
}
