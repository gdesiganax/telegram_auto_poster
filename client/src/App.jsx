import React, { useCallback, useEffect, useMemo, useState } from "react";

const emptyConfig = {
  enabled: false,
  intervalMinutes: 60,
  jitterMinutes: 0,
  activeHours: { startHour: 0, endHour: 23, timezone: "UTC" },
  message: "",
  disableWebPagePreview: false,
  inlineButton: { enabled: false, text: "", url: "" },
  delayBetweenGroupsMs: 2000,
  groups: [],
  lastPostedAt: 0,
  logs: [],
  groupDiscovery: { state: "starting", message: "Connecting to Telegram for group discovery." }
};

function useTelegram() {
  return window.Telegram?.WebApp;
}

function formatTime(timestamp) {
  if (!timestamp) return "Never";
  return new Date(timestamp).toLocaleString();
}

function App() {
  const telegram = useTelegram();
  const [config, setConfig] = useState(emptyConfig);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [newGroup, setNewGroup] = useState({ name: "", id: "" });
  const [showLogs, setShowLogs] = useState(true);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    telegram?.ready();
    telegram?.expand();
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [telegram]);

  const request = useCallback(async (endpoint, options = {}) => {
    const initData = telegram?.initData || "";
    const response = await fetch(endpoint, {
      ...options,
      headers: {
        "content-type": "application/json",
        "x-telegram-init-data": initData,
        ...options.headers
      }
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `Request failed (${response.status}).`);
    return body;
  }, [telegram]);

  useEffect(() => {
    let alive = true;
    request("/api/config")
      .then((data) => { if (alive) setConfig(data); })
      .catch((cause) => { if (alive) setError(cause.message); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [request]);

  const update = (key, value) => setConfig((current) => ({ ...current, [key]: value }));
  const updateHours = (key, value) => setConfig((current) => ({
    ...current,
    activeHours: { ...current.activeHours, [key]: Number(value) }
  }));
  const updateButton = (key, value) => setConfig((current) => ({
    ...current,
    inlineButton: { ...current.inlineButton, [key]: value }
  }));

  async function perform(label, action) {
    setBusy(label);
    setNotice("");
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(cause.message);
    } finally {
      setBusy("");
    }
  }

  function saveSettings() {
    return perform("save", async () => {
      const saved = await request("/api/config", { method: "POST", body: JSON.stringify(config) });
      setConfig(saved);
      setNotice("Settings saved.");
    });
  }

  function postNow() {
    return perform("post", async () => {
      const result = await request("/api/post-now", { method: "POST", body: "{}" });
      const latest = await request("/api/config");
      setConfig(latest);
      setNotice(`Broadcast finished. Last run: ${formatTime(result.lastPostedAt)}.`);
    });
  }

  function testGroup(id) {
    return perform(`test:${id}`, async () => {
      const result = await request("/api/test-group", { method: "POST", body: JSON.stringify({ id }) });
      const latest = await request("/api/config");
      setConfig(latest);
      if (result.status === "Sent") setNotice("Test post sent.");
      else setError(`Test post failed: ${result.status}`);
    });
  }

  function refreshGroups() {
    return perform("refresh", async () => {
      const latest = await request("/api/config");
      setConfig((current) => ({
        ...current,
        groups: latest.groups,
        groupDiscovery: latest.groupDiscovery
      }));
      setNotice("Group list refreshed.");
    });
  }

  function addGroup(event) {
    event.preventDefault();
    const name = newGroup.name.trim();
    const id = newGroup.id.trim();
    if (!name || !id) return setError("Enter both a group label and chat ID.");
    if (config.groups.some((group) => group.id === id)) return setError("That chat ID is already listed.");
    setConfig((current) => ({
      ...current,
      groups: [...current.groups, { id, name, active: true, lastStatus: "" }]
    }));
    setNewGroup({ name: "", id: "" });
    setError("");
  }

  const nextAt = useMemo(() => config.lastPostedAt
    ? config.lastPostedAt + config.intervalMinutes * 60_000
    : null, [config.lastPostedAt, config.intervalMinutes]);
  const remaining = nextAt ? Math.max(0, Math.ceil((nextAt - now) / 1000)) : null;
  const countdown = remaining === null
    ? "Not scheduled yet"
    : remaining === 0
      ? "Due (when active hours allow)"
      : `Next due in ${Math.floor(remaining / 3600)}h ${Math.floor((remaining % 3600) / 60)}m`;

  if (loading) return <main className="shell"><div className="loading">Loading dashboard…</div></main>;

  return (
    <main className="shell">
      <header className="topbar">
        <div>
          <div className="eyebrow">BOT CONTROL PANEL</div>
          <h1>Posting dashboard</h1>
        </div>
        <span className={`status-pill ${config.enabled ? "on" : ""}`}>
          <i /> {config.enabled ? "Active" : "Paused"}
        </span>
      </header>

      {error && <div className="alert error" role="alert">{error}<button onClick={() => setError("")}>×</button></div>}
      {notice && <div className="alert success" role="status">{notice}<button onClick={() => setNotice("")}>×</button></div>}

      <section className="panel status-panel">
        <div className="status-copy">
          <div className="section-kicker">AUTOMATION</div>
          <h2>Scheduled posting</h2>
          <p>Posts are sent by your bot to active groups only.</p>
        </div>
        <label className="switch" aria-label="Enable scheduled posting">
          <input type="checkbox" checked={config.enabled} onChange={(event) => update("enabled", event.target.checked)} />
          <span />
        </label>
        <div className="status-metrics">
          <div><span>Last run</span><strong>{formatTime(config.lastPostedAt)}</strong></div>
          <div><span>Schedule</span><strong>{countdown}</strong></div>
        </div>
        <div className="actions">
          <button className="button secondary" onClick={saveSettings} disabled={Boolean(busy)}>
            {busy === "save" ? "Saving…" : "Save settings"}
          </button>
          <button className="button primary" onClick={postNow} disabled={Boolean(busy) || !config.message.trim()}>
            {busy === "post" ? "Posting…" : "Post now"}
          </button>
        </div>
      </section>

      <section className="panel">
        <div className="section-heading"><div><div className="section-kicker">TIMING</div><h2>Schedule & behavior</h2></div></div>
        <div className="form-grid">
          <label>Interval <span className="input-wrap"><input type="number" min="5" max="10080" value={config.intervalMinutes} onChange={(e) => update("intervalMinutes", Number(e.target.value))} /><em>minutes</em></span></label>
          <label>Random delay <span className="input-wrap"><input type="number" min="0" max="1440" value={config.jitterMinutes} onChange={(e) => update("jitterMinutes", Number(e.target.value))} /><em>minutes</em></span></label>
          <label>Start hour <span className="input-wrap"><input type="number" min="0" max="23" value={config.activeHours.startHour} onChange={(e) => updateHours("startHour", e.target.value)} /><em>hour</em></span></label>
          <label>End hour <span className="input-wrap"><input type="number" min="0" max="23" value={config.activeHours.endHour} onChange={(e) => updateHours("endHour", e.target.value)} /><em>hour</em></span></label>
          <label>Group delay <span className="input-wrap"><input type="number" min="0" max="60000" step="100" value={config.delayBetweenGroupsMs} onChange={(e) => update("delayBetweenGroupsMs", Number(e.target.value))} /><em>ms</em></span></label>
          <label>Timezone <input type="text" value={config.activeHours.timezone} onChange={(e) => setConfig((c) => ({ ...c, activeHours: { ...c.activeHours, timezone: e.target.value } }))} placeholder="UTC" /></label>
        </div>
        <label className="check-row"><input type="checkbox" checked={config.disableWebPagePreview} onChange={(e) => update("disableWebPagePreview", e.target.checked)} /><span><b>Disable link previews</b><small>Hide webpage previews in Telegram posts.</small></span></label>
      </section>

      <section className="panel">
        <div className="section-heading"><div><div className="section-kicker">CONTENT</div><h2>Message composer</h2></div><span className="counter">{config.message.length}/4096</span></div>
        <label className="field-label" htmlFor="message">Post message <small>Telegram HTML formatting is supported.</small></label>
        <textarea id="message" rows="6" maxLength="4096" value={config.message} onChange={(e) => update("message", e.target.value)} placeholder="Write the message your bot will post…" />
        <div className="preview-label">LIVE PREVIEW</div>
        <div className="preview-card">
          <div className="bot-avatar">B</div>
          <div className="preview-content"><strong>Your bot</strong><p>{config.message || "Your message preview will appear here."}</p>{config.inlineButton.enabled && config.inlineButton.text && <button className="preview-button">{config.inlineButton.text}</button>}</div>
        </div>
        <label className="check-row compact"><input type="checkbox" checked={config.inlineButton.enabled} onChange={(e) => updateButton("enabled", e.target.checked)} /><span><b>Attach inline URL button</b></span></label>
        {config.inlineButton.enabled && <div className="form-grid button-fields">
          <label>Button label<input type="text" maxLength="64" value={config.inlineButton.text} onChange={(e) => updateButton("text", e.target.value)} placeholder="Open link" /></label>
          <label>Target URL<input type="url" value={config.inlineButton.url} onChange={(e) => updateButton("url", e.target.value)} placeholder="https://example.com" /></label>
        </div>}
      </section>

      <section className="panel">
        <div className="section-heading">
          <div><div className="section-kicker">DESTINATIONS</div><h2>Target groups <span className="count">{config.groups.length}</span></h2></div>
          <button className="small-button" onClick={refreshGroups} disabled={Boolean(busy)}>{busy === "refresh" ? "Refreshing…" : "Refresh"}</button>
        </div>
        <div className={`discovery-status ${config.groupDiscovery?.state === "error" ? "failed" : ""}`}>
          <strong>{config.groupDiscovery?.state === "connected" ? "Automatic group discovery is on" : "Automatic group discovery"}</strong>
          <span>{config.groupDiscovery?.message || "Waiting for Telegram connection status."}</span>
          <small>Telegram only lets the bot post in groups it has joined. Any group the bot joins is listed automatically if you are a member, whoever added it, as long as the bot has permission to post. Newly discovered groups start inactive; enable them only when ready. Groups the bot joined before discovery was running must be added manually.</small>
        </div>
        {config.groups.length === 0 ? <div className="empty">No groups found yet. Add the bot to a group or enter its chat ID below.</div> :
          <div className="group-list">{config.groups.map((group) => <div className="group-row" key={group.id}>
            <label className="check-row group-check"><input type="checkbox" checked={group.active} onChange={(e) => update("groups", config.groups.map((item) => item.id === group.id ? { ...item, active: e.target.checked } : item))} /><span><b>{group.name}</b><small>{group.id}{group.lastStatus ? ` · ${group.lastStatus}` : ""}</small></span></label>
            <div className="group-actions">
              <button className="small-button" onClick={() => testGroup(group.id)} disabled={Boolean(busy)}>{busy === `test:${group.id}` ? "…" : "Test"}</button>
              <button className="small-button danger" aria-label={`Delete ${group.name}`} onClick={() => update("groups", config.groups.filter((item) => item.id !== group.id))}>Delete</button>
            </div>
          </div>)}</div>}
        <form className="add-group" onSubmit={addGroup}>
          <label>Group label<input type="text" value={newGroup.name} onChange={(e) => setNewGroup({ ...newGroup, name: e.target.value })} placeholder="Community group" /></label>
          <label>Chat ID / @username<input type="text" value={newGroup.id} onChange={(e) => setNewGroup({ ...newGroup, id: e.target.value })} placeholder="-1001234567890" /></label>
          <button className="button secondary" type="submit">Add group</button>
        </form>
      </section>

      <section className="panel">
        <button className="log-toggle" onClick={() => setShowLogs((value) => !value)} aria-expanded={showLogs}>
          <span><span className="section-kicker">DELIVERY HISTORY</span><strong>Recent activity <span className="count">{config.logs.length}</span></strong></span>
          <span className={`chevron ${showLogs ? "open" : ""}`}>⌄</span>
        </button>
        {showLogs && (config.logs.length ? <div className="log-list">{[...config.logs].reverse().map((entry, index) => <div className="log-row" key={`${entry.timestamp}-${index}`}>
          <span className={`log-dot ${entry.status === "Sent" ? "good" : "bad"}`} />
          <div><strong>{entry.groupName || "Group"} — {entry.status}</strong>{entry.error && <small>{entry.error}</small>}<time>{formatTime(entry.timestamp)}</time></div>
        </div>)}</div> : <div className="empty">No delivery attempts yet.</div>)}
      </section>
      <footer>Settings are stored on this server. Keep the bot in each target group.</footer>
    </main>
  );
}

export default App;
