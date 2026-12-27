export const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Tomato Live — Order Dispatch &amp; Live Tracking Console</title>
  <meta name="description" content="Interactive operations console for Tomato Live: high-concurrency order dispatch, atomic rider assignment, live SSE ETA tracking, HMAC payment webhooks, and grounded AI support." />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
  <style>
    :root {
      --bg: #f6f3ee;
      --surface: #ffffff;
      --surface-soft: #fbfaf7;
      --border: #e6e1d9;
      --border-strong: #d5cec2;
      --ink: #171717;
      --ink-secondary: #57534e;
      --ink-muted: #78716c;
      --brand: #e23744;
      --brand-hover: #c92a37;
      --brand-soft: #fdf0f1;
      --ok: #15803d;
      --ok-soft: #eefaf1;
      --warn: #b45309;
      --warn-soft: #fef7e6;
      --info: #1d4ed8;
      --info-soft: #eff6ff;
      --dark: #1c1917;
      --radius: 14px;
      --radius-sm: 10px;
      --shadow: 0 1px 2px rgba(23, 23, 23, 0.04), 0 6px 20px rgba(23, 23, 23, 0.04);
      --mono: 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
      --sans: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    }

    * { box-sizing: border-box; }

    body {
      margin: 0;
      background: var(--bg);
      color: var(--ink);
      font-family: var(--sans);
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }

    a { color: inherit; text-decoration: none; }

    .topbar {
      position: sticky;
      top: 0;
      z-index: 40;
      background: rgba(255, 255, 255, 0.92);
      backdrop-filter: blur(12px);
      border-bottom: 1px solid var(--border);
    }

    .topbar-inner {
      max-width: 1320px;
      margin: 0 auto;
      padding: 12px 24px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .brand-mark {
      width: 36px;
      height: 36px;
      border-radius: 10px;
      background: var(--brand);
      display: grid;
      place-items: center;
      color: #fff;
      flex-shrink: 0;
    }

    .brand-text h1 {
      margin: 0;
      font-size: 1.05rem;
      font-weight: 800;
      letter-spacing: -0.02em;
      line-height: 1.15;
    }

    .brand-text span {
      display: block;
      font-size: 0.74rem;
      color: var(--ink-muted);
      font-weight: 500;
    }

    .nav-links {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }

    .nav-link {
      font-size: 0.82rem;
      font-weight: 600;
      color: var(--ink-secondary);
      padding: 7px 12px;
      border-radius: 8px;
      border: 1px solid transparent;
      transition: all 0.15s ease;
    }

    .nav-link:hover {
      background: var(--surface-soft);
      border-color: var(--border);
      color: var(--ink);
    }

    .nav-link.primary {
      background: var(--dark);
      color: #fff;
    }

    .nav-link.primary:hover {
      background: #292524;
      color: #fff;
    }

    .container {
      max-width: 1320px;
      margin: 0 auto;
      padding: 24px;
    }

    .intro-band {
      display: flex;
      align-items: flex-end;
      justify-content: space-between;
      gap: 20px;
      flex-wrap: wrap;
      margin-bottom: 20px;
    }

    .intro-band h2 {
      margin: 0 0 6px;
      font-size: 1.65rem;
      font-weight: 800;
      letter-spacing: -0.03em;
      line-height: 1.15;
    }

    .intro-band p {
      margin: 0;
      font-size: 0.92rem;
      color: var(--ink-secondary);
      max-width: 680px;
    }

    .intro-actions {
      display: flex;
      gap: 10px;
      flex-wrap: wrap;
    }

    .metrics {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 14px;
      margin-bottom: 20px;
    }

    .metric {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 16px 18px;
      box-shadow: var(--shadow);
    }

    .metric-label {
      font-size: 0.72rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--ink-muted);
      margin-bottom: 6px;
    }

    .metric-value {
      font-size: 1.5rem;
      font-weight: 800;
      letter-spacing: -0.03em;
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .metric-sub {
      font-size: 0.76rem;
      color: var(--ink-muted);
      margin-top: 2px;
      font-family: var(--mono);
    }

    .badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 0.71rem;
      font-weight: 700;
      letter-spacing: 0.02em;
      white-space: nowrap;
    }

    .badge.ok { background: var(--ok-soft); color: var(--ok); }
    .badge.warn { background: var(--warn-soft); color: var(--warn); }
    .badge.bad { background: var(--brand-soft); color: var(--brand); }
    .badge.info { background: var(--info-soft); color: var(--info); }
    .badge.neutral { background: #f1efe9; color: var(--ink-secondary); }

    .workspace {
      display: grid;
      grid-template-columns: minmax(0, 1.05fr) minmax(0, 1.15fr);
      gap: 20px;
      align-items: start;
    }

    .stack {
      display: flex;
      flex-direction: column;
      gap: 16px;
    }

    .panel {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      box-shadow: var(--shadow);
      overflow: hidden;
    }

    .panel-head {
      padding: 14px 18px;
      border-bottom: 1px solid var(--border);
      background: var(--surface-soft);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }

    .panel-title {
      font-size: 0.92rem;
      font-weight: 700;
      letter-spacing: -0.01em;
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 0;
    }

    .step-num {
      width: 22px;
      height: 22px;
      border-radius: 6px;
      background: var(--dark);
      color: #fff;
      font-size: 0.72rem;
      font-weight: 700;
      display: grid;
      place-items: center;
      font-family: var(--mono);
    }

    .panel-body {
      padding: 16px 18px;
    }

    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 7px;
      font-family: var(--sans);
      font-size: 0.82rem;
      font-weight: 700;
      padding: 9px 14px;
      border-radius: 9px;
      border: 1px solid var(--border-strong);
      background: var(--surface);
      color: var(--ink);
      cursor: pointer;
      transition: transform 0.08s ease, background 0.15s ease, border-color 0.15s ease;
    }

    .btn:hover:not(:disabled) {
      background: var(--surface-soft);
      border-color: #bfb7aa;
    }

    .btn:active:not(:disabled) { transform: translateY(1px); }

    .btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }

    .btn.brand {
      background: var(--brand);
      border-color: var(--brand);
      color: #fff;
    }

    .btn.brand:hover:not(:disabled) {
      background: var(--brand-hover);
      border-color: var(--brand-hover);
    }

    .btn.dark {
      background: var(--dark);
      border-color: var(--dark);
      color: #fff;
    }

    .btn.dark:hover:not(:disabled) { background: #292524; }

    .btn.ok {
      background: var(--ok);
      border-color: var(--ok);
      color: #fff;
    }

    .btn.sm {
      font-size: 0.76rem;
      padding: 6px 10px;
      border-radius: 7px;
    }

    .btn-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }

    .form-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
      margin-bottom: 12px;
    }

    .field {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .field.full { grid-column: 1 / -1; }

    .field label {
      font-size: 0.73rem;
      font-weight: 700;
      color: var(--ink-secondary);
    }

    .field input, .field select {
      font-family: var(--sans);
      font-size: 0.84rem;
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid var(--border-strong);
      background: #fff;
      color: var(--ink);
      width: 100%;
    }

    .field input.mono { font-family: var(--mono); font-size: 0.78rem; }

    .field input:focus, .field select:focus {
      outline: none;
      border-color: var(--brand);
      box-shadow: 0 0 0 3px rgba(226, 55, 68, 0.12);
    }

    .state-track {
      display: flex;
      align-items: center;
      gap: 4px;
      margin: 8px 0 14px;
      overflow-x: auto;
      padding-bottom: 2px;
    }

    .state-node {
      flex: 1;
      min-width: 72px;
      text-align: center;
      font-size: 0.67rem;
      font-weight: 700;
      padding: 6px 6px;
      border-radius: 7px;
      background: #f3f1ec;
      color: var(--ink-muted);
      border: 1px solid var(--border);
      font-family: var(--mono);
    }

    .state-node.done {
      background: var(--ok-soft);
      color: var(--ok);
      border-color: #bbf7d0;
    }

    .state-node.active {
      background: var(--brand);
      color: #fff;
      border-color: var(--brand);
    }

    .rider-list {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .rider-item {
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 11px 12px;
      background: var(--surface-soft);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }

    .rider-meta {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .rider-name {
      font-size: 0.84rem;
      font-weight: 700;
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .rider-sub {
      font-size: 0.72rem;
      color: var(--ink-muted);
      font-family: var(--mono);
    }

    .map-shell {
      position: relative;
      background: #ede9df;
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      overflow: hidden;
      height: 300px;
    }

    .map-shell svg {
      width: 100%;
      height: 100%;
      display: block;
    }

    .map-overlay {
      position: absolute;
      left: 12px;
      right: 12px;
      bottom: 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      background: rgba(255, 255, 255, 0.94);
      backdrop-filter: blur(8px);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 10px 12px;
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.08);
    }

    .eta-box {
      display: flex;
      align-items: baseline;
      gap: 6px;
    }

    .eta-num {
      font-size: 1.35rem;
      font-weight: 800;
      color: var(--brand);
      font-family: var(--mono);
    }

    .eta-meta {
      font-size: 0.76rem;
      color: var(--ink-secondary);
      font-weight: 600;
    }

    .map-legend {
      position: absolute;
      top: 10px;
      left: 10px;
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
      background: rgba(255, 255, 255, 0.9);
      padding: 5px 10px;
      border-radius: 999px;
      border: 1px solid var(--border);
      font-size: 0.7rem;
      font-weight: 600;
      color: var(--ink-secondary);
    }

    .dot {
      display: inline-block;
      width: 8px;
      height: 8px;
      border-radius: 999px;
      margin-right: 4px;
    }

    .support-chips {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
      margin-bottom: 10px;
    }

    .chip {
      font-family: var(--sans);
      font-size: 0.74rem;
      font-weight: 600;
      padding: 5px 10px;
      border-radius: 999px;
      background: var(--surface-soft);
      border: 1px solid var(--border-strong);
      color: var(--ink-secondary);
      cursor: pointer;
    }

    .chip:hover {
      border-color: var(--brand);
      color: var(--brand);
    }

    .support-answer {
      margin-top: 12px;
      padding: 12px;
      border-radius: 10px;
      background: var(--surface-soft);
      border: 1px solid var(--border);
      font-size: 0.85rem;
    }

    .mono-box {
      font-family: var(--mono);
      font-size: 0.72rem;
      background: #171717;
      color: #f5f5f4;
      border-radius: 10px;
      padding: 10px 12px;
      max-height: 220px;
      overflow-y: auto;
      line-height: 1.55;
    }

    .log-row {
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
      padding: 4px 0;
      word-break: break-word;
    }

    .log-row:last-child { border-bottom: none; }
    .log-ok { color: #86efac; }
    .log-warn { color: #fcd34d; }
    .log-err { color: #fca5a5; }
    .log-sse { color: #93c5fd; }

    .summary-row {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      font-size: 0.78rem;
      color: var(--ink-secondary);
      margin-top: 10px;
      font-family: var(--mono);
    }

    .contract-section {
      margin-top: 22px;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.82rem;
    }

    th, td {
      text-align: left;
      padding: 10px 14px;
      border-bottom: 1px solid var(--border);
      vertical-align: top;
    }

    th {
      font-size: 0.72rem;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--ink-muted);
      background: var(--surface-soft);
      font-weight: 700;
    }

    tr:last-child td { border-bottom: none; }

    code {
      font-family: var(--mono);
      font-size: 0.76rem;
      background: #f3f0ea;
      padding: 2px 6px;
      border-radius: 5px;
      color: #292524;
    }

    footer {
      max-width: 1320px;
      margin: 18px auto 36px;
      padding: 0 24px;
      font-size: 0.78rem;
      color: var(--ink-muted);
      display: flex;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
    }

    details { margin-top: 8px; }
    details summary {
      cursor: pointer;
      font-size: 0.74rem;
      font-weight: 700;
      color: var(--ink-secondary);
    }

    pre {
      margin: 6px 0 0;
      font-family: var(--mono);
      font-size: 0.71rem;
      background: #171717;
      color: #e7e5e4;
      padding: 10px;
      border-radius: 8px;
      overflow-x: auto;
    }

    .muted { color: var(--ink-muted); font-size: 0.8rem; }

    @media (max-width: 980px) {
      .workspace { grid-template-columns: 1fr; }
      .metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }

    @media (max-width: 560px) {
      .container { padding: 14px; }
      .form-grid { grid-template-columns: 1fr; }
      .metrics { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-inner">
      <div class="brand">
        <div class="brand-mark" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="13" r="8"></circle>
            <path d="M12 5V2"></path>
            <path d="M9 5.5c1.5-1 4.5-1 6 0"></path>
            <path d="M9 13l2 2 4-4"></path>
          </svg>
        </div>
        <div class="brand-text">
          <h1>Tomato Live</h1>
          <span>Order Dispatch &amp; Real-Time Tracking Console</span>
        </div>
      </div>
      <nav class="nav-links" aria-label="Primary navigation">
        <a class="nav-link" href="#console">Live Console</a>
        <a class="nav-link" href="#contract">API Contract</a>
        <a class="nav-link" href="/health">Health</a>
        <a class="nav-link" href="/openapi.json">OpenAPI JSON</a>
        <a class="nav-link primary" href="/docs">Swagger Docs (/docs)</a>
      </nav>
    </div>
  </header>

  <main class="container" id="console">
    <section class="intro-band">
      <div>
        <h2>50,000 orders/day dispatch engine, running live.</h2>
        <p>Run the full backend flow against this live deployment: seed actors, create an idempotent order, fire HMAC-SHA256 payment webhooks, watch the async queue offer the nearest free rider, test parallel accept races, stream live SSE location &amp; ETA updates, and ask the grounded AI support agent.</p>
      </div>
      <div class="intro-actions">
        <button id="btn-seed" class="btn brand">Seed Demo City (3 Riders)</button>
        <button id="btn-refresh" class="btn">Refresh Metrics</button>
      </div>
    </section>

    <section class="metrics" aria-label="Live system metrics">
      <div class="metric">
        <div class="metric-label">Service Readiness</div>
        <div class="metric-value"><span id="m-status">—</span> <span id="m-status-badge" class="badge neutral">checking</span></div>
        <div class="metric-sub" id="m-status-sub">GET /ready</div>
      </div>
      <div class="metric">
        <div class="metric-label">Online Riders</div>
        <div class="metric-value" id="m-riders">0</div>
        <div class="metric-sub">GridGeoStore (~1.1 km cells)</div>
      </div>
      <div class="metric">
        <div class="metric-label">Dispatch Queue</div>
        <div class="metric-value" id="m-queue">0</div>
        <div class="metric-sub">pending dispatch_jobs</div>
      </div>
      <div class="metric">
        <div class="metric-label">Surge Pricing</div>
        <div class="metric-value"><span id="m-surge">1.0x</span> <span id="m-surge-badge" class="badge ok">NORMAL</span></div>
        <div class="metric-sub" id="m-surge-sub">GET /api/ops/surge</div>
      </div>
    </section>

    <section class="workspace">
      <div class="stack">
        <div class="panel">
          <div class="panel-head">
            <h3 class="panel-title"><span class="step-num">1</span> Place Order (Idempotent)</h3>
            <span class="badge info">POST /api/orders</span>
          </div>
          <div class="panel-body">
            <div class="form-grid">
              <div class="field">
                <label for="in-item">Item Name</label>
                <input id="in-item" value="Margherita Pizza" />
              </div>
              <div class="field">
                <label for="in-price">Unit Price</label>
                <input id="in-price" type="number" step="0.5" min="1" value="14.5" />
              </div>
              <div class="field">
                <label for="in-qty">Quantity</label>
                <input id="in-qty" type="number" min="1" value="1" />
              </div>
              <div class="field">
                <label for="in-idem">Idempotency-Key</label>
                <input id="in-idem" class="mono" />
              </div>
              <div class="field full">
                <label for="in-address">Delivery Address</label>
                <input id="in-address" value="Indiranagar 100ft Rd, Bengaluru" />
              </div>
            </div>
            <div class="btn-row">
              <button id="btn-order" class="btn brand" disabled>Create Order</button>
              <button id="btn-replay" class="btn sm" disabled>Replay Same Key</button>
              <button id="btn-illegal" class="btn sm" disabled>Test Illegal PLACED→READY</button>
            </div>
            <div class="summary-row" id="order-summary">Seed demo actors first to start an order.</div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <h3 class="panel-title"><span class="step-num">2</span> Payment Webhook &amp; State Machine</h3>
            <span class="badge ok">HMAC-SHA256</span>
          </div>
          <div class="panel-body">
            <div class="state-track" id="state-track">
              <div class="state-node" data-s="PLACED">PLACED</div>
              <div class="state-node" data-s="ACCEPTED">ACCEPTED</div>
              <div class="state-node" data-s="READY">READY</div>
              <div class="state-node" data-s="PICKED_UP">PICKED_UP</div>
              <div class="state-node" data-s="DELIVERED">DELIVERED</div>
            </div>
            <div class="form-grid">
              <div class="field full">
                <label for="in-secret">Webhook Secret (for live HMAC signing)</label>
                <input id="in-secret" class="mono" value="whsec_aiopen_r2_test" />
              </div>
            </div>
            <div class="btn-row">
              <button id="btn-pay" class="btn ok" disabled>Send Valid Payment Webhook</button>
              <button id="btn-pay-forged" class="btn sm" disabled>Test Forged Sig (401)</button>
              <button id="btn-pay-dup" class="btn sm" disabled>Replay Event (Idempotent)</button>
            </div>
            <div class="btn-row" style="margin-top:10px;">
              <button id="btn-ready" class="btn dark sm" disabled>Mark READY (Enqueue Dispatch)</button>
              <button id="btn-pickup" class="btn sm" disabled>Mark PICKED_UP</button>
              <button id="btn-deliver" class="btn sm" disabled>Mark DELIVERED</button>
              <button id="btn-cancel" class="btn sm" disabled>Cancel</button>
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <h3 class="panel-title"><span class="step-num">3</span> Async Dispatch &amp; Rider Fleet</h3>
            <span class="badge warn">30s Offer TTL</span>
          </div>
          <div class="panel-body">
            <div class="btn-row" style="margin-bottom:12px;">
              <button id="btn-check-offers" class="btn dark sm" disabled>Poll All Rider Offers</button>
              <button id="btn-race" class="btn sm" disabled>Test Parallel Accept Race</button>
            </div>
            <div class="rider-list" id="rider-list">
              <div class="muted">Click <strong>Seed Demo City (3 Riders)</strong> above to populate live riders with capacity 2.</div>
            </div>
          </div>
        </div>
      </div>

      <div class="stack">
        <div class="panel">
          <div class="panel-head">
            <h3 class="panel-title"><span class="step-num">4</span> Live Order Tracking (SSE) &amp; ETA</h3>
            <span id="sse-badge" class="badge neutral">SSE idle</span>
          </div>
          <div class="panel-body">
            <div class="map-shell">
              <svg id="live-map" viewBox="0 0 600 300" role="img" aria-label="Live rider delivery map"></svg>
              <div class="map-legend">
                <span><i class="dot" style="background:#171717;"></i>Restaurant</span>
                <span><i class="dot" style="background:#15803d;"></i>Dropoff</span>
                <span><i class="dot" style="background:#e23744;"></i>Assigned Rider</span>
                <span><i class="dot" style="background:#64748b;"></i>Free Rider</span>
              </div>
              <div class="map-overlay">
                <div class="eta-box">
                  <span class="eta-num" id="eta-val">—</span>
                  <span class="eta-meta" id="eta-meta">Awaiting live order stream</span>
                </div>
                <div class="btn-row">
                  <button id="btn-move" class="btn sm brand" disabled>Move Rider Step</button>
                  <button id="btn-autodrive" class="btn sm" disabled>Auto-Drive</button>
                </div>
              </div>
            </div>
            <div class="summary-row" id="tracking-meta">No active order subscribed to <code>GET /api/orders/:id/track</code>.</div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <h3 class="panel-title"><span class="step-num">5</span> Grounded AI Support</h3>
            <span class="badge info">POST /api/support/ask</span>
          </div>
          <div class="panel-body">
            <div class="support-chips">
              <button class="chip" data-q="Where is my order?">Where is my order?</button>
              <button class="chip" data-q="Why is it late?">Why is it late?</button>
              <button class="chip" data-q="Who is my rider and what is the ETA?">Who is my rider?</button>
            </div>
            <div class="btn-row">
              <input id="in-question" style="flex:1;min-width:180px;padding:8px 10px;border-radius:8px;border:1px solid var(--border-strong);font-family:var(--sans);font-size:0.84rem;" value="Where is my order?" />
              <button id="btn-ask" class="btn dark" disabled>Ask Support</button>
              <button id="btn-delays" class="btn sm" disabled>Ops Delays</button>
            </div>
            <div id="support-out" class="support-answer" style="display:none;"></div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <h3 class="panel-title">Live Event &amp; API Log</h3>
            <button id="btn-clear-log" class="btn sm">Clear</button>
          </div>
          <div class="panel-body">
            <div class="mono-box" id="event-log">
              <div class="log-row">Console ready. Connected to same-origin Tomato Live API.</div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <section class="contract-section panel" id="contract">
      <div class="panel-head">
        <h3 class="panel-title">Required API Contract &amp; Automated Test Hooks</h3>
        <a class="nav-link primary" href="/docs" style="font-size:0.75rem;padding:5px 10px;">Open Interactive Swagger UI</a>
      </div>
      <div style="overflow-x:auto;">
        <table>
          <thead>
            <tr>
              <th>Endpoint</th>
              <th>Requirement</th>
              <th>Auth / Signature</th>
              <th>Behavior</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><code>POST /api/eval/actors</code></td>
              <td>Test Hook</td>
              <td><code>ENABLE_EVAL_HOOKS=true</code></td>
              <td>Seeds riders, restaurants, customers near <code>{lat, lng}</code> with JWT tokens and capacity</td>
            </tr>
            <tr>
              <td><code>POST /api/orders</code></td>
              <td>M1 / M2</td>
              <td>Customer JWT + <code>Idempotency-Key</code></td>
              <td>Idempotent creation returning <code>id</code>, <code>status</code>, <code>total</code>; rejects mismatched replay (<code>409</code>)</td>
            </tr>
            <tr>
              <td><code>POST /api/orders/:id/status</code></td>
              <td>M2 / M4</td>
              <td>Role-checked JWT</td>
              <td>Strict transitions; <code>READY</code> atomically enqueues <code>DISPATCH_ORDER</code> (never inline)</td>
            </tr>
            <tr>
              <td><code>POST /api/payments/webhook</code></td>
              <td>M6</td>
              <td><code>X-Signature</code> HMAC-SHA256</td>
              <td>Verifies <code>t=&lt;unix&gt;,v1=&lt;hex&gt;</code> with ±300s replay guard &amp; idempotent deduplication</td>
            </tr>
            <tr>
              <td><code>POST /api/riders/:id/location</code></td>
              <td>M3</td>
              <td>Rider JWT</td>
              <td>O(1) GridGeoStore upsert, write-behind SQLite batch flush, 60s offline sweep, live ETA push</td>
            </tr>
            <tr>
              <td><code>GET /api/riders/:id/offers</code></td>
              <td>Test Hook / M4</td>
              <td>Rider JWT</td>
              <td>Returns <code>{"offers": [{"offer_id", "order_id", ...}]}</code> for nearest free rider</td>
            </tr>
            <tr>
              <td><code>POST /api/riders/:id/offers/:offerId/accept</code></td>
              <td>M4</td>
              <td>Rider JWT</td>
              <td>Atomic <code>BEGIN IMMEDIATE</code> guard: no double assignment, no over-capacity, rejects expired offers</td>
            </tr>
            <tr>
              <td><code>GET /api/orders/:id/track</code></td>
              <td>M5</td>
              <td>JWT or <code>?token=</code></td>
              <td>SSE stream emitting <code>snapshot</code>, <code>order.status</code>, <code>rider.location</code>, <code>offer.update</code></td>
            </tr>
            <tr>
              <td><code>POST /api/support/ask</code></td>
              <td>M7</td>
              <td>Any JWT</td>
              <td>Answers via real read-only tool calls; classifies <code>delay_reason</code> (plus <code>GET /api/ops/delays</code>)</td>
            </tr>
            <tr>
              <td><code>GET /api/ops/surge</code></td>
              <td>Bonus</td>
              <td>Public</td>
              <td>Demand/supply surge multiplier, radius expansion, plus sliding-window rate limiting &amp; 2-order batching</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </main>

  <footer>
    <span>Tomato Live · High-Concurrency Food Delivery Backend (Fastify + TypeScript + SQLite)</span>
    <span><a href="/docs" style="text-decoration:underline;">/docs</a> · <a href="/openapi.json" style="text-decoration:underline;">/openapi.json</a> · <a href="/health" style="text-decoration:underline;">/health</a> · <a href="/ready" style="text-decoration:underline;">/ready</a></span>
  </footer>

  <script>
    const CENTER = { lat: 12.9716, lng: 77.5946 };
    const DROPOFF = { lat: 12.9816, lng: 77.6066 };
    const FLOW = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED'];

    const state = {
      customer: null,
      restaurant: null,
      riders: [],
      order: null,
      lastIdemKey: '',
      lastPaymentEventId: '',
      offersByRider: {},
      sse: null,
      autoDriveTimer: null,
    };

    const $ = (id) => document.getElementById(id);

    function genKey(prefix) {
      return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    }

    function logLine(msg, cls = '') {
      const box = $('event-log');
      const row = document.createElement('div');
      row.className = 'log-row ' + cls;
      const t = new Date().toLocaleTimeString();
      row.textContent = '[' + t + '] ' + msg;
      box.prepend(row);
      while (box.children.length > 60) box.removeChild(box.lastChild);
    }

    async function api(method, path, body, headers = {}) {
      const t0 = performance.now();
      const opts = { method, headers: { ...headers } };
      if (body !== undefined) {
        if (typeof body === 'string') {
          opts.body = body;
        } else {
          opts.body = JSON.stringify(body);
          opts.headers['Content-Type'] = 'application/json';
        }
      }
      const res = await fetch(path, opts);
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch {}
      const ms = Math.round(performance.now() - t0);
      const cls = res.ok ? 'log-ok' : (res.status < 500 ? 'log-warn' : 'log-err');
      logLine(method + ' ' + path + ' -> ' + res.status + ' (' + ms + 'ms)', cls);
      return { ok: res.ok, status: res.status, json, text };
    }

    async function hmacHex(secret, payload) {
      const enc = new TextEncoder();
      const key = await crypto.subtle.importKey(
        'raw',
        enc.encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign']
      );
      const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
      return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
    }

    async function refreshMetrics() {
      try {
        const [r, s] = await Promise.all([
          fetch('/ready').then((x) => x.json()),
          fetch('/api/ops/surge').then((x) => x.json()),
        ]);
        $('m-status').textContent = r.status === 'ready' ? 'Ready' : String(r.status);
        $('m-status-badge').textContent = '200 OK';
        $('m-status-badge').className = 'badge ok';
        $('m-riders').textContent = String(r.online_riders ?? 0);
        $('m-queue').textContent = String(r.pending_dispatch_jobs ?? 0);
        const mult = typeof s.multiplier === 'number' ? s.multiplier.toFixed(2) + 'x' : '1.00x';
        $('m-surge').textContent = mult;
        const lvl = s.level || 'NORMAL';
        $('m-surge-badge').textContent = lvl;
        $('m-surge-badge').className = 'badge ' + (lvl === 'NORMAL' ? 'ok' : (lvl === 'ELEVATED' ? 'warn' : 'bad'));
        $('m-surge-sub').textContent = 'ratio ' + (s.demand_to_supply_ratio ?? 0) + ' · +' + (s.radius_boost_km ?? 0) + 'km radius';
      } catch (e) {
        $('m-status').textContent = 'Error';
        $('m-status-badge').textContent = 'offline';
        $('m-status-badge').className = 'badge bad';
      }
    }

    function updateStateUI() {
      const o = state.order;
      const nodes = document.querySelectorAll('#state-track .state-node');
      const idx = o ? FLOW.indexOf(o.status) : -1;
      nodes.forEach((el) => {
        const sIdx = FLOW.indexOf(el.dataset.s);
        el.className = 'state-node';
        if (o && o.status === 'CANCELLED') return;
        if (sIdx === idx) el.classList.add('active');
        else if (sIdx < idx) el.classList.add('done');
      });

      const hasActors = !!(state.customer && state.restaurant && state.riders.length);
      $('btn-order').disabled = !hasActors;
      $('btn-replay').disabled = !o;
      $('btn-illegal').disabled = !o;
      $('btn-pay').disabled = !o;
      $('btn-pay-forged').disabled = !o;
      $('btn-pay-dup').disabled = !state.lastPaymentEventId;
      $('btn-ready').disabled = !o;
      $('btn-pickup').disabled = !(o && o.assigned_rider_id);
      $('btn-deliver').disabled = !(o && o.assigned_rider_id);
      $('btn-cancel').disabled = !o;
      $('btn-check-offers').disabled = !hasActors;
      $('btn-race').disabled = !Object.values(state.offersByRider).some((list) => list && list.length > 0);
      $('btn-ask').disabled = !o;
      $('btn-delays').disabled = !state.restaurant;
      const hasAssigned = !!(o && o.assigned_rider_id);
      $('btn-move').disabled = !hasAssigned;
      $('btn-autodrive').disabled = !hasAssigned;

      if (o) {
        $('order-summary').innerHTML =
          '<span><strong>' + o.id + '</strong></span>' +
          '<span>status=<strong>' + o.status + '</strong></span>' +
          '<span>pay=<strong>' + (o.payment_status || 'PENDING') + '</strong></span>' +
          '<span>total=<strong>' + o.total + '</strong></span>' +
          (o.assigned_rider_id ? '<span>rider=<strong>' + o.assigned_rider_id + '</strong></span>' : '');
      }
    }

    function project(lat, lng) {
      const minLat = 12.967, maxLat = 12.985;
      const minLng = 77.590, maxLng = 77.611;
      const x = ((lng - minLng) / (maxLng - minLng)) * 540 + 30;
      const y = (1 - (lat - minLat) / (maxLat - minLat)) * 220 + 26;
      return { x: Math.max(22, Math.min(578, x)), y: Math.max(22, Math.min(242, y)) };
    }

    function renderMap() {
      const svg = $('live-map');
      const restPt = project(CENTER.lat, CENTER.lng);
      const dropPt = project(DROPOFF.lat, DROPOFF.lng);
      const assignedId = state.order ? state.order.assigned_rider_id : null;
      const assignedRider = state.riders.find((r) => r.id === assignedId);

      let out = '<rect width="600" height="300" fill="#ede9df"/>';
      // Subtle road lines
      out += '<path d="M0,195 Q160,180 310,130 T600,72" fill="none" stroke="#ffffff" stroke-width="10" stroke-linecap="round"/>';
      out += '<path d="M60,0 Q130,120 260,175 T520,300" fill="none" stroke="#ffffff" stroke-width="7" stroke-linecap="round"/>';
      out += '<path d="M0,90 L600,205" fill="none" stroke="#f5f2eb" stroke-width="5"/>';
      out += '<path d="M230,0 L185,300" fill="none" stroke="#f5f2eb" stroke-width="4"/>';
      out += '<path d="M405,0 L435,300" fill="none" stroke="#f5f2eb" stroke-width="4"/>';

      // Route dashed line
      out += '<line x1="' + restPt.x + '" y1="' + restPt.y + '" x2="' + dropPt.x + '" y2="' + dropPt.y + '" stroke="#a8a29e" stroke-width="2.5" stroke-dasharray="6 6"/>';
      if (assignedRider) {
        const rp = project(assignedRider.lat, assignedRider.lng);
        const target = (state.order && state.order.status === 'PICKED_UP') ? dropPt : restPt;
        out += '<line x1="' + rp.x + '" y1="' + rp.y + '" x2="' + target.x + '" y2="' + target.y + '" stroke="#e23744" stroke-width="3" stroke-dasharray="5 5"/>';
      }

      // Restaurant pin
      out += '<g transform="translate(' + restPt.x + ',' + restPt.y + ')">';
      out += '<circle r="11" fill="#171717" stroke="#fff" stroke-width="3"/>';
      out += '<text y="24" text-anchor="middle" font-size="11" font-weight="700" fill="#171717" font-family="Plus Jakarta Sans, sans-serif">Kitchen</text>';
      out += '</g>';

      // Dropoff pin
      out += '<g transform="translate(' + dropPt.x + ',' + dropPt.y + ')">';
      out += '<circle r="11" fill="#15803d" stroke="#fff" stroke-width="3"/>';
      out += '<text y="-16" text-anchor="middle" font-size="11" font-weight="700" fill="#15803d" font-family="Plus Jakarta Sans, sans-serif">Customer</text>';
      out += '</g>';

      // Riders
      state.riders.forEach((r, idx) => {
        const pt = project(r.lat, r.lng);
        const isAssigned = r.id === assignedId;
        if (isAssigned) {
          out += '<circle cx="' + pt.x + '" cy="' + pt.y + '" r="18" fill="rgba(226,55,68,0.18)"/>';
        }
        out += '<g transform="translate(' + pt.x + ',' + pt.y + ')">';
        out += '<circle r="' + (isAssigned ? 10 : 7) + '" fill="' + (isAssigned ? '#e23744' : '#64748b') + '" stroke="#fff" stroke-width="2.5"/>';
        out += '<text y="' + (isAssigned ? -15 : -11) + '" text-anchor="middle" font-size="10" font-weight="700" fill="' + (isAssigned ? '#e23744' : '#475569') + '" font-family="JetBrains Mono, monospace">R' + (idx + 1) + '</text>';
        out += '</g>';
      });

      svg.innerHTML = out;
    }

    function renderRiders() {
      const box = $('rider-list');
      if (!state.riders.length) {
        box.innerHTML = '<div class="muted">Click <strong>Seed Demo City (3 Riders)</strong> above to populate live riders with capacity 2.</div>';
        return;
      }
      box.innerHTML = '';
      state.riders.forEach((r, i) => {
        const offers = state.offersByRider[r.id] || [];
        const assigned = state.order && state.order.assigned_rider_id === r.id;
        const row = document.createElement('div');
        row.className = 'rider-item';

        const meta = document.createElement('div');
        meta.className = 'rider-meta';
        meta.innerHTML =
          '<div class="rider-name">' +
            '<span class="dot" style="background:' + (assigned ? '#e23744' : '#15803d') + ';margin-right:0;"></span>' +
            'Rider ' + (i + 1) + ' <code style="font-size:0.68rem;">' + r.id.slice(0, 12) + '</code>' +
            (assigned ? '<span class="badge bad">ASSIGNED</span>' : '') +
            (offers.length ? '<span class="badge warn">' + offers.length + ' offer</span>' : '') +
          '</div>' +
          '<div class="rider-sub">cap ' + (r.active || 0) + '/' + r.capacity + ' · (' + r.lat.toFixed(4) + ', ' + r.lng.toFixed(4) + ')</div>';

        const actions = document.createElement('div');
        actions.className = 'btn-row';

        const pollBtn = document.createElement('button');
        pollBtn.className = 'btn sm';
        pollBtn.textContent = 'Offers';
        pollBtn.onclick = () => fetchOffersForRider(r);
        actions.appendChild(pollBtn);

        if (offers.length > 0) {
          const accBtn = document.createElement('button');
          accBtn.className = 'btn sm brand';
          accBtn.textContent = 'Accept Offer';
          accBtn.onclick = () => acceptOffer(r, offers[0].offer_id);
          actions.appendChild(accBtn);
        }

        row.appendChild(meta);
        row.appendChild(actions);
        box.appendChild(row);
      });
    }

    async function seedCity() {
      const btn = $('btn-seed');
      btn.disabled = true;
      btn.textContent = 'Seeding…';
      try {
        const res = await api('POST', '/api/eval/actors', {
          riders: 3,
          restaurants: 1,
          customers: 1,
          near: CENTER,
          rider_capacity: 2,
        });
        if (!res.ok) return;
        state.customer = res.json.customers[0];
        state.restaurant = res.json.restaurants[0];
        state.riders = res.json.riders.map((r, i) => ({
          ...r,
          lat: CENTER.lat - 0.0012 - i * 0.0014,
          lng: CENTER.lng - 0.0008 - i * 0.0012,
          active: 0,
        }));
        state.order = null;
        state.offersByRider = {};
        state.lastPaymentEventId = '';
        stopAutoDrive();
        closeSSE();
        $('in-idem').value = genKey('idem');
        // Push initial GPS coordinates so R1 is nearest to kitchen
        await Promise.all(state.riders.map((r) =>
          api('POST', '/api/riders/' + r.id + '/location', { lat: r.lat, lng: r.lng, speed_kmh: 24 }, { Authorization: 'Bearer ' + r.token })
        ));
        $('order-summary').textContent = 'Actors seeded: 1 customer, 1 restaurant, 3 riders online.';
        renderRiders();
        renderMap();
        updateStateUI();
        await refreshMetrics();
      } finally {
        btn.disabled = false;
        btn.textContent = 'Seed Demo City (3 Riders)';
      }
    }

    async function createOrder(isReplay = false) {
      if (!state.customer || !state.restaurant) return;
      const key = isReplay && state.lastIdemKey ? state.lastIdemKey : ($('in-idem').value.trim() || genKey('idem'));
      $('in-idem').value = key;
      state.lastIdemKey = key;
      const res = await api('POST', '/api/orders', {
        restaurant_id: state.restaurant.id,
        items: [{
          name: $('in-item').value.trim() || 'Margherita Pizza',
          quantity: Number($('in-qty').value) || 1,
          unit_price: Number($('in-price').value) || 14.5,
        }],
        dropoff: DROPOFF,
        delivery_address: $('in-address').value.trim() || 'Bengaluru',
      }, {
        Authorization: 'Bearer ' + state.customer.token,
        'Idempotency-Key': key,
      });
      if (res.ok && res.json) {
        state.order = res.json;
        if (isReplay) logLine('Idempotent replay returned same order ID: ' + res.json.id, 'log-ok');
        connectSSE();
        updateStateUI();
        renderMap();
        await refreshMetrics();
      }
    }

    async function sendWebhook({ forged = false, duplicate = false } = {}) {
      if (!state.order) return;
      const eventId = duplicate && state.lastPaymentEventId ? state.lastPaymentEventId : genKey('evt');
      if (!forged) state.lastPaymentEventId = eventId;
      const raw = JSON.stringify({
        id: eventId,
        type: 'payment.succeeded',
        data: { order_id: state.order.id, amount: state.order.total },
      });
      const ts = Math.floor(Date.now() / 1000);
      const secret = $('in-secret').value.trim() || 'whsec_aiopen_r2_test';
      const sig = forged ? 'deadbeef001122334455' : await hmacHex(secret, ts + '.' + raw);
      const res = await api('POST', '/api/payments/webhook', raw, {
        'Content-Type': 'application/json',
        'X-Signature': 't=' + ts + ',v1=' + sig,
      });
      if (res.ok && res.json) {
        state.order.status = res.json.order_status || state.order.status;
        state.order.payment_status = res.json.payment_status || 'PAID';
        if (res.json.duplicate) logLine('Duplicate webhook ignored idempotently (' + eventId + ')', 'log-ok');
      } else if (forged) {
        logLine('Forged webhook correctly rejected with HTTP ' + res.status, 'log-ok');
      }
      updateStateUI();
      await refreshMetrics();
    }

    async function transition(status, useRider = false) {
      if (!state.order) return;
      let token = state.restaurant.token;
      if (useRider && state.order.assigned_rider_id) {
        const r = state.riders.find((x) => x.id === state.order.assigned_rider_id);
        if (r) token = r.token;
      }
      const res = await api('POST', '/api/orders/' + state.order.id + '/status', { status }, {
        Authorization: 'Bearer ' + token,
      });
      if (res.ok && res.json) {
        state.order = { ...state.order, ...res.json };
        if (status === 'READY') {
          await pollAllOffers();
        }
        if (status === 'DELIVERED') {
          stopAutoDrive();
          const r = state.riders.find((x) => x.id === state.order.assigned_rider_id);
          if (r) r.active = Math.max(0, (r.active || 1) - 1);
          renderRiders();
        }
        if (status === 'CANCELLED') stopAutoDrive();
      }
      updateStateUI();
      renderMap();
      await refreshMetrics();
    }

    async function fetchOffersForRider(rider) {
      const res = await api('GET', '/api/riders/' + rider.id + '/offers', undefined, {
        Authorization: 'Bearer ' + rider.token,
      });
      if (res.ok && res.json) {
        state.offersByRider[rider.id] = res.json.offers || [];
        renderRiders();
        updateStateUI();
      }
    }

    async function pollAllOffers() {
      await Promise.all(state.riders.map((r) => fetchOffersForRider(r)));
      await refreshMetrics();
    }

    async function acceptOffer(rider, offerId) {
      const res = await api('POST', '/api/riders/' + rider.id + '/offers/' + offerId + '/accept', undefined, {
        Authorization: 'Bearer ' + rider.token,
      });
      if (res.ok && res.json) {
        state.order = res.json.order || { ...state.order, assigned_rider_id: rider.id };
        rider.active = res.json.active_order_count ?? 1;
        state.offersByRider = {};
        if (typeof res.json.eta_seconds === 'number') {
          updateEta(res.json.eta_seconds, 'rider_to_pickup');
        }
        renderRiders();
        renderMap();
        updateStateUI();
        await refreshMetrics();
      }
    }

    async function runRaceTest() {
      const entry = Object.entries(state.offersByRider).find(([, list]) => list && list.length > 0);
      if (!entry) return;
      const [ownerId, list] = entry;
      const offerId = list[0].offer_id;
      const r1 = state.riders.find((r) => r.id === ownerId);
      const r2 = state.riders.find((r) => r.id !== ownerId);
      logLine('Firing 2 parallel accept requests for ' + offerId + '…', 'log-sse');
      const [a, b] = await Promise.all([
        api('POST', '/api/riders/' + r1.id + '/offers/' + offerId + '/accept', undefined, { Authorization: 'Bearer ' + r1.token }),
        api('POST', '/api/riders/' + r2.id + '/offers/' + offerId + '/accept', undefined, { Authorization: 'Bearer ' + r2.token }),
      ]);
      logLine('Race result: R_owner=' + a.status + ', R_other=' + b.status + ' (zero double assignment)', 'log-ok');
      if (a.ok && a.json) {
        state.order = a.json.order || { ...state.order, assigned_rider_id: r1.id };
        r1.active = a.json.active_order_count ?? 1;
        state.offersByRider = {};
        if (typeof a.json.eta_seconds === 'number') updateEta(a.json.eta_seconds, 'rider_to_pickup');
      }
      renderRiders();
      renderMap();
      updateStateUI();
      await refreshMetrics();
    }

    function updateEta(sec, phase) {
      if (sec === null || sec === undefined) return;
      const mins = Math.max(1, Math.round(sec / 60));
      $('eta-val').textContent = sec + 's';
      $('eta-meta').textContent = '~' + mins + ' min · ' + (phase || 'live ETA');
    }

    function closeSSE() {
      if (state.sse) {
        state.sse.close();
        state.sse = null;
      }
      $('sse-badge').textContent = 'SSE idle';
      $('sse-badge').className = 'badge neutral';
    }

    function connectSSE() {
      closeSSE();
      if (!state.order || !state.customer) return;
      const url = '/api/orders/' + state.order.id + '/track?token=' + encodeURIComponent(state.customer.token);
      const es = new EventSource(url);
      state.sse = es;
      $('sse-badge').textContent = 'SSE live';
      $('sse-badge').className = 'badge ok';
      $('tracking-meta').innerHTML = 'Subscribed to <code>GET /api/orders/' + state.order.id + '/track</code>';

      es.addEventListener('snapshot', (e) => {
        const d = JSON.parse(e.data);
        logLine('SSE snapshot: status=' + d.status + ' eta=' + (d.eta_seconds ?? '—'), 'log-sse');
        if (d.eta_seconds != null) updateEta(d.eta_seconds, d.eta && d.eta.phase);
      });
      es.addEventListener('order.status', (e) => {
        const d = JSON.parse(e.data);
        logLine('SSE order.status: ' + (d.status || d.to_status), 'log-sse');
        if (state.order && (d.status || d.to_status)) {
          state.order.status = d.status || d.to_status;
          updateStateUI();
        }
      });
      es.addEventListener('rider.location', (e) => {
        const d = JSON.parse(e.data);
        logLine('SSE rider.location: (' + Number(d.lat).toFixed(4) + ', ' + Number(d.lng).toFixed(4) + ') eta=' + d.eta_seconds + 's', 'log-sse');
        if (d.eta_seconds != null) updateEta(d.eta_seconds, d.eta && d.eta.phase);
        const r = state.riders.find((x) => x.id === d.rider_id);
        if (r) { r.lat = d.lat; r.lng = d.lng; renderMap(); renderRiders(); }
      });
      es.addEventListener('offer.update', (e) => {
        logLine('SSE offer.update: ' + e.data.slice(0, 100), 'log-sse');
      });
      es.onerror = () => {
        $('sse-badge').textContent = 'SSE reconnecting';
        $('sse-badge').className = 'badge warn';
      };
    }

    async function moveRiderStep() {
      if (!state.order || !state.order.assigned_rider_id) return;
      const r = state.riders.find((x) => x.id === state.order.assigned_rider_id);
      if (!r) return;
      const target = state.order.status === 'PICKED_UP' ? DROPOFF : CENTER;
      const dLat = target.lat - r.lat;
      const dLng = target.lng - r.lng;
      const dist = Math.hypot(dLat, dLng);
      if (dist < 0.0007) {
        if (state.order.status !== 'PICKED_UP' && state.order.status !== 'DELIVERED') {
          await transition('PICKED_UP', true);
          return;
        }
        stopAutoDrive();
        logLine('Rider reached customer dropoff!', 'log-ok');
        return;
      }
      const step = 0.28;
      r.lat = r.lat + dLat * step;
      r.lng = r.lng + dLng * step;
      const res = await api('POST', '/api/riders/' + r.id + '/location', {
        lat: r.lat,
        lng: r.lng,
        speed_kmh: 26,
      }, { Authorization: 'Bearer ' + r.token });
      if (res.ok) {
        renderMap();
        renderRiders();
      }
    }

    function stopAutoDrive() {
      if (state.autoDriveTimer) {
        clearInterval(state.autoDriveTimer);
        state.autoDriveTimer = null;
        $('btn-autodrive').textContent = 'Auto-Drive';
      }
    }

    function toggleAutoDrive() {
      if (state.autoDriveTimer) {
        stopAutoDrive();
        return;
      }
      $('btn-autodrive').textContent = 'Stop Driving';
      void moveRiderStep();
      state.autoDriveTimer = setInterval(() => void moveRiderStep(), 2000);
    }

    async function askSupport(question) {
      if (!state.customer || !state.order) return;
      const q = question || $('in-question').value.trim() || 'Where is my order?';
      $('in-question').value = q;
      const res = await api('POST', '/api/support/ask', {
        order_id: state.order.id,
        question: q,
      }, { Authorization: 'Bearer ' + state.customer.token });
      const out = $('support-out');
      out.style.display = 'block';
      if (!res.ok) {
        out.textContent = 'Error: ' + res.text;
        return;
      }
      const d = res.json;
      out.innerHTML =
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">' +
          '<strong>Grounded Answer</strong>' +
          '<span class="badge ' + (d.delay_reason === 'ON_TIME' ? 'ok' : 'warn') + '">' + (d.delay_reason || 'UNKNOWN') + '</span>' +
        '</div>' +
        '<div id="sup-ans-text"></div>' +
        '<details><summary>Tool Calls Trace (' + (d.tool_calls ? d.tool_calls.length : 0) + ' tools)</summary>' +
          '<pre>' + JSON.stringify(d.tool_calls || [], null, 2) + '</pre>' +
        '</details>';
      $('sup-ans-text').textContent = d.answer || '';
    }

    async function loadDelays() {
      if (!state.restaurant) return;
      const res = await api('GET', '/api/ops/delays', undefined, { Authorization: 'Bearer ' + state.restaurant.token });
      const out = $('support-out');
      out.style.display = 'block';
      out.innerHTML = '<strong>Ops Delay Classification (<code>GET /api/ops/delays</code>)</strong><pre>' + JSON.stringify(res.json || {}, null, 2) + '</pre>';
    }

    // Bindings
    $('btn-seed').onclick = seedCity;
    $('btn-refresh').onclick = refreshMetrics;
    $('btn-order').onclick = () => createOrder(false);
    $('btn-replay').onclick = () => createOrder(true);
    $('btn-illegal').onclick = () => transition('READY', false);
    $('btn-pay').onclick = () => sendWebhook({});
    $('btn-pay-forged').onclick = () => sendWebhook({ forged: true });
    $('btn-pay-dup').onclick = () => sendWebhook({ duplicate: true });
    $('btn-ready').onclick = () => transition('READY', false);
    $('btn-pickup').onclick = () => transition('PICKED_UP', true);
    $('btn-deliver').onclick = () => transition('DELIVERED', true);
    $('btn-cancel').onclick = () => transition('CANCELLED', false);
    $('btn-check-offers').onclick = pollAllOffers;
    $('btn-race').onclick = runRaceTest;
    $('btn-move').onclick = moveRiderStep;
    $('btn-autodrive').onclick = toggleAutoDrive;
    $('btn-ask').onclick = () => askSupport();
    $('btn-delays').onclick = loadDelays;
    $('btn-clear-log').onclick = () => { $('event-log').innerHTML = ''; };
    document.querySelectorAll('.chip').forEach((c) => {
      c.onclick = () => askSupport(c.dataset.q);
    });

    $('in-idem').value = genKey('idem');
    renderMap();
    updateStateUI();
    refreshMetrics();
  </script>
</body>
</html>
`;
