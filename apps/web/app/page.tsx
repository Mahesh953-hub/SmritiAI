import { Activity, Brain, Copy, Database, Gauge, RefreshCcw, Settings, TerminalSquare, Wrench } from "lucide-react";
import type { ReactNode } from "react";

const skills = [
  { label: "concise-responder", state: "active" },
  { label: "code-assistant", state: "standby" },
  { label: "web-search", state: "standby" }
] as const;

export default function HomePage() {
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
            <div className="boot-line muted">Memory offline. Model router pending configuration.</div>
            <div className="boot-line muted">Pipeline scaffold ready for typed events.</div>
          </div>

          <article className="message assistant">
            <div className="message-meta">
              <span>Smriti</span>
              <span>0 tokens out</span>
            </div>
            <p>
              The runtime shell is ready. Configure auth, storage, and an engine tier to begin executing real agent
              queries.
            </p>
            <div className="message-actions">
              <button className="icon-button" type="button" aria-label="Copy response">
                <Copy size={16} />
              </button>
              <button className="icon-button" type="button" aria-label="Regenerate response">
                <RefreshCcw size={16} />
              </button>
            </div>
          </article>
        </section>

        <aside className="stats" aria-label="Agent stats">
          <Panel title="Token Budget" icon={<Gauge size={18} />}>
            <div className="meter" aria-label="0 of 8192 tokens used">
              <span style={{ width: "0%" }} />
            </div>
            <div className="split">
              <span>0 / 8192</span>
              <span>reserved 1024</span>
            </div>
          </Panel>

          <Panel title="Active Skills" icon={<Activity size={18} />}>
            <ul className="skill-list">
              {skills.map((skill) => (
                <li key={skill.label}>
                  <span className={skill.state === "active" ? "dot active" : "dot"} />
                  {skill.label}
                </li>
              ))}
            </ul>
          </Panel>

          <Panel title="Memory" icon={<Brain size={18} />}>
            <div className="split">
              <span>Retrieved</span>
              <strong>0 chunks</strong>
            </div>
            <div className="split">
              <span>Written</span>
              <strong>0 chunks</strong>
            </div>
          </Panel>

          <Panel title="Last Tool Calls" icon={<Wrench size={18} />}>
            <p className="empty">No tool calls yet.</p>
          </Panel>

          <Panel title="Pipeline Trace" icon={<Database size={18} />}>
            <ol className="trace">
              <li>InputProcessor</li>
              <li>MemoryRetriever</li>
              <li>SkillResolver</li>
              <li>TokenBudgetManager</li>
              <li>PromptAssembler</li>
            </ol>
          </Panel>
        </aside>
      </section>

      <form className="composer">
        <textarea aria-label="Message Smriti" placeholder="Message Smriti..." rows={2} />
        <button type="submit">Send</button>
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
