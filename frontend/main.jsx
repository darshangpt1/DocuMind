import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
// Render a deliberately small Markdown subset without inserting untrusted HTML.
function AnswerText({ text }) {
  const inline = (line) =>
    line
      .split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
      .map((part, i) =>
        part.startsWith('**') && part.endsWith('**') ? (
          <strong key={i}>{part.slice(2, -2)}</strong>
        ) : part.startsWith('`') && part.endsWith('`') ? (
          <code key={i}>{part.slice(1, -1)}</code>
        ) : (
          part
        )
      );
  const blocks = [];
  let list = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      list = null;
      continue;
    }
    const bullet = line.match(/^[-*]\s+(.+)$/),
      number = line.match(/^\d+\.\s+(.+)$/);
    if (bullet || number) {
      const type = bullet ? 'ul' : 'ol';
      if (list?.type !== type) {
        list = { type, items: [] };
        blocks.push(list);
      }
      list.items.push((bullet || number)[1]);
      continue;
    }
    list = null;
    const heading = line.match(/^#{1,6}\s+(.+)$/);
    blocks.push({ type: heading ? 'heading' : 'p', text: heading ? heading[1] : line });
  }
  return (
    <div className="answer">
      {blocks.map((block, i) =>
        block.type === 'ul' || block.type === 'ol' ? (
          React.createElement(
            block.type,
            { key: i },
            block.items.map((item, j) => <li key={j}>{inline(item)}</li>)
          )
        ) : block.type === 'heading' ? (
          <h4 key={i}>{inline(block.text)}</h4>
        ) : (
          <p key={i}>{inline(block.text)}</p>
        )
      )}
    </div>
  );
}
function App() {
  const [token, setToken] = useState(sessionStorage.getItem('dm-token') || '');
  const [docs, setDocs] = useState([]),
    [scope, setScope] = useState([]),
    [email, setEmail] = useState(''),
    [password, setPassword] = useState(''),
    [query, setQuery] = useState(''),
    [method, setMethod] = useState('hybrid'),
    [exact, setExact] = useState(false),
    [cache, setCache] = useState(true),
    [topK, setTopK] = useState(5),
    [result, setResult] = useState(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [provider, setProvider] = useState('');
  async function api(path, options = {}) {
    const headers = { ...options.headers };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (options.body && !(options.body instanceof FormData))
      headers['Content-Type'] = 'application/json';
    const r = await fetch('/api' + path, { ...options, headers });
    const data = r.status === 204 ? null : await r.json();
    if (!r.ok) throw Error(data.error || r.statusText);
    return data;
  }
  async function run(fn) {
    setError('');
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function refresh() {
    setDocs(await api('/documents'));
  }
  useEffect(() => {
    if (!token) return;
    let stop = false;
    async function poll() {
      try {
        const d = await api('/documents');
        if (!stop) setDocs(d);
      } catch (e) {
        if (!stop) setError(e.message);
      }
    }
    poll();
    const timer = setInterval(poll, 2000);
    api('/health')
      .then((x) => {
        if (!stop) setProvider(x.provider);
      })
      .catch(() => {});
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [token]);
  const login = (type) =>
    run(async () => {
      const data = await api('/auth/' + type, {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      sessionStorage.setItem('dm-token', data.token);
      setToken(data.token);
      setPassword('');
    });
  const action = (id, method, path = '') =>
    run(async () => {
      await api('/documents/' + id + path, { method });
      setScope((s) => s.filter((x) => x !== id));
      setResult(null);
      await refresh();
    });
  const ask = (mode) =>
    run(async () => {
      setResult(null);
      setResult(
        await api('/' + mode, {
          method: 'POST',
          body: JSON.stringify({
            query,
            method,
            exact,
            cache,
            topK,
            documentIds: scope.length ? scope : null,
          }),
        })
      );
    });
  return (
    <main>
      <header>
        <div>
          <div className="eyebrow">DOCUMENT INTELLIGENCE</div>
          <h1>
            DocuMind<span>.</span>
          </h1>
        </div>
        {token && (
          <button
            className="secondary"
            onClick={() => {
              sessionStorage.removeItem('dm-token');
              setToken('');
              setDocs([]);
              setScope([]);
              setResult(null);
            }}
          >
            Sign out
          </button>
        )}
      </header>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {!token ? (
        <section className="login">
          <h2>Your knowledge, searchable.</h2>
          <p>Sign in or create a private document library.</p>
          <label>
            Email
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label>
            Password
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <div className="actions">
            <button disabled={busy} onClick={() => login('login')}>
              Sign in
            </button>
            <button disabled={busy} className="secondary" onClick={() => login('register')}>
              Create account
            </button>
          </div>
        </section>
      ) : (
        <>
          <div className="provider">
            Provider: <strong>{provider || 'loading'}</strong>
            {provider === 'mock' && ' — deterministic infrastructure mode, not Gemini'}
          </div>
          <div className="layout">
            <section>
              <h2>Document library</h2>
              <p>PDF, TXT, Markdown, CSV · 10 MB max</p>
              <input
                type="file"
                accept=".pdf,.txt,.md,.csv"
                disabled={busy}
                onChange={(e) => {
                  const file = e.target.files[0];
                  e.target.value = '';
                  if (file)
                    run(async () => {
                      const fd = new FormData();
                      fd.append('file', file);
                      await api('/documents', { method: 'POST', body: fd });
                      await refresh();
                    });
                }}
              />
              <p className="muted">
                Select documents to restrict search. No selection means all ready documents.
              </p>
              {docs.map((d) => (
                <article key={d.id}>
                  <label className="doc">
                    <input
                      type="checkbox"
                      disabled={d.status !== 'ready'}
                      checked={scope.includes(d.id)}
                      onChange={(e) =>
                        setScope((s) =>
                          e.target.checked ? [...s, d.id] : s.filter((x) => x !== d.id)
                        )
                      }
                    />
                    <strong>{d.title}</strong>
                  </label>
                  <small>
                    {d.status} · {d.progress}% · {d.chunk_count} chunks · v{d.generation}
                  </small>
                  {d.error && <p className="error">{d.error}</p>}
                  <div className="actions">
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() => action(d.id, 'POST', '/reindex')}
                    >
                      Reindex
                    </button>
                    <button
                      className="danger"
                      disabled={busy}
                      onClick={() => {
                        if (confirm('Delete this document?')) action(d.id, 'DELETE');
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </article>
              ))}
            </section>
            <section>
              <h2>Explore your documents</h2>
              <textarea
                placeholder="Ask a question or search for a passage…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <div className="settings">
                <label>
                  Retrieval
                  <select value={method} onChange={(e) => setMethod(e.target.value)}>
                    <option value="hybrid">Hybrid RRF</option>
                    <option value="semantic">Semantic</option>
                    <option value="keyword">Keyword</option>
                  </select>
                </label>
                <label>
                  Top K
                  <input
                    type="number"
                    min="1"
                    max="20"
                    value={topK}
                    onChange={(e) => setTopK(Number(e.target.value))}
                  />
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={exact}
                    onChange={(e) => setExact(e.target.checked)}
                  />
                  Exact vector
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={cache}
                    onChange={(e) => setCache(e.target.checked)}
                  />
                  Cache
                </label>
              </div>
              <div className="actions">
                <button disabled={busy || !query.trim()} onClick={() => ask('ask')}>
                  Ask question
                </button>
                <button
                  className="secondary"
                  disabled={busy || !query.trim()}
                  onClick={() => ask('search')}
                >
                  Inspect retrieval
                </button>
              </div>
              {busy && <p>Processing…</p>}
              {result && (
                <div className="result">
                  <div className="metrics">
                    {result.method} · {result.timing.totalMs.toFixed(1)} ms server ·{' '}
                    {result.timing.cacheHit ? 'cache hit' : 'cache miss'}
                  </div>
                  {result.answer && (
                    <>
                      <h3>Answer</h3>
                      <AnswerText text={result.answer} />
                      <h3>Sources</h3>
                      {result.sources.map((s) => (
                        <article key={s.id}>
                          <strong>
                            [{s.citation}] {s.title}
                          </strong>
                          <small>
                            {s.page ? `Page ${s.page} · ` : ''}Chunk {s.ordinal}
                          </small>
                          <p>{s.text}</p>
                        </article>
                      ))}
                    </>
                  )}
                  <h3>Retrieved passages</h3>
                  {result.results.map((r) => (
                    <article key={r.id}>
                      <strong>{r.title}</strong>
                      <small>
                        {r.page ? `Page ${r.page} · ` : ''}Chunk {r.ordinal} · Score{' '}
                        {Number(r.score).toFixed(4)}
                      </small>
                      <p>{r.text}</p>
                    </article>
                  ))}
                  {!result.results.length && <p>No matching passages.</p>}
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </main>
  );
}
createRoot(document.getElementById('root')).render(<App />);
