<script lang="ts">
  import type { ApiResponse } from '$lib/types';
  import { SvelteMap } from 'svelte/reactivity';
  import {
    formatDuration,
    formatSize,
    getDurationColor,
    getDurationGlow,
    getSizeColor,
    getSizeGlow,
  } from '$lib/utils/format';
  import { redactApiResponse, redactErrorMessage } from '$lib/utils/redaction';
  import CodeBlock from './CodeBlock.svelte';
  import Icon from './Icon.svelte';
  interface Props {
    response: ApiResponse | null;
    expect?: unknown;
    error?: string;
    snapshotOnly?: boolean;
    hideCredentials?: boolean;
    hideCredentialsOptions?: { headers: boolean; auth: boolean; body: boolean; query: boolean };
  }
  let {
    response: rawResponse = null,
    expect = undefined,
    error = undefined,
    snapshotOnly: _snapshotOnly = false,
    hideCredentials = true,
    hideCredentialsOptions = { headers: true, auth: true, body: true, query: true },
  }: Props = $props();
  let response = $derived.by(() => redactApiResponse(rawResponse, { hideCredentials, hideCredentialsOptions }));
  let displayError = $derived(
    error ? redactErrorMessage(error, { hideCredentials, hideCredentialsOptions }) : error,
  );
  let selectedTab = $state<'body' | 'headers' | 'cookies'>('body');
  let panelElement: HTMLDivElement;
  const expectedBody = $derived.by(() => {
    if (expect === undefined || expect === null) return undefined;
    if (typeof expect === 'object' && 'body' in (expect as Record<string, unknown>)) {
      return (expect as { body: unknown }).body;
    }
    return expect;
  });
  const expectedStatus = $derived.by(() => {
    if (expect === undefined || expect === null) return undefined;
    if (typeof expect === 'object' && 'status' in (expect as Record<string, unknown>)) {
      return (expect as { status: number }).status;
    }
    return undefined;
  });
  const expectedHeaders = $derived.by(() => {
    if (expect === undefined || expect === null) return undefined;
    if (typeof expect === 'object' && 'headers' in (expect as Record<string, unknown>)) {
      return (expect as { headers: Record<string, string> }).headers;
    }
    return undefined;
  });
  const expectedCookies = $derived.by(() => {
    if (expect === undefined || expect === null) return undefined;
    if (typeof expect === 'object' && 'cookies' in (expect as Record<string, unknown>)) {
      return (expect as { cookies: Record<string, string> }).cookies;
    }
    return undefined;
  });
  const statusMatches = $derived(expectedStatus !== undefined && response ? response.status === expectedStatus : null);
  function getHeaderStatus(key: string): 'match' | 'mismatch' | null {
    if (!expectedHeaders || !rawResponse) return null;
    const lowerKey = key.toLowerCase();
    const expKey = Object.keys(expectedHeaders).find((k) => k.toLowerCase() === lowerKey);
    const rawKey = Object.keys(rawResponse.headers).find((k) => k.toLowerCase() === lowerKey);
    if (!expKey || !rawKey) return null;
    const expVal = expectedHeaders[expKey];
    return String(expVal) === String(rawResponse.headers[rawKey]) ? 'match' : 'mismatch';
  }
  // Cookie names match exactly (case-sensitive), unlike headers: the interceptor
  // records `expect.cookies` keyed by exact cookie name (cookiesArrayToMap /
  // ensureCookiesMap), so lookup here stays exact to mirror that behavior.
  type CookieEntry = NonNullable<ApiResponse['cookies']>[number];
  function cookieIdentity(cookie: Pick<CookieEntry, 'name' | 'domain' | 'path'>): string {
    return `${cookie.name}|${cookie.domain ?? ''}|${cookie.path ?? ''}`;
  }
  let cookieRows = $derived.by(() => {
    const seen = new SvelteMap<string, number>();
    return (response?.cookies ?? []).map((cookie) => {
      const base = cookieIdentity(cookie);
      const occurrence = seen.get(base) ?? 0;
      seen.set(base, occurrence + 1);
      return { cookie, key: occurrence === 0 ? base : `${base}#${occurrence}` };
    });
  });
  function getCookieStatus(cookie: CookieEntry): 'match' | 'mismatch' | null {
    if (!expectedCookies || !rawResponse?.cookies) return null;
    const identity = cookieIdentity(cookie);
    const expectedEntry =
      identity in expectedCookies
        ? expectedCookies[identity]
        : cookie.name in expectedCookies
          ? expectedCookies[cookie.name]
          : undefined;
    if (expectedEntry === undefined) return null;
    const rawCookie = rawResponse.cookies.find((c) => cookieIdentity(c) === identity);
    if (!rawCookie) return null;
    return String(expectedEntry) === String(rawCookie.value) ? 'match' : 'mismatch';
  }
  const statusConfig = $derived.by(() => {
    if (!response) return null;
    const s = response.status;
    if (s >= 200 && s < 300) return { color: '#4ade80', glow: 'rgba(74,222,128,0.35)', label: 'OK' };
    if (s >= 300 && s < 400) return { color: '#facc15', glow: 'rgba(250,204,21,0.35)', label: 'REDIR' };
    if (s >= 400 && s < 500) return { color: '#EF4444', glow: 'rgba(239,68,68,0.35)', label: 'ERROR' };
    if (s >= 500) return { color: '#fb923c', glow: 'rgba(251,146,60,0.35)', label: 'SERVER' };
    return { color: '#94a3b8', glow: 'rgba(148,163,184,0.2)', label: 'INFO' };
  });
  let formattedSize = $derived.by(() => {
    if (!response) return '';
    return formatSize(response.size);
  });
  const sizeColor = $derived.by(() => {
    if (!response) return '#94a3b8';
    return getSizeColor(response.size);
  });
  const sizeGlow = $derived.by(() => {
    if (!response) return 'rgba(148,163,184,0.2)';
    return getSizeGlow(response.size);
  });
  const retryCount = $derived(response?.retryCount ?? 0);
  const attempts = $derived(response?.attempts ?? []);
  $effect(() => {
    // Inyección de estilos globales del panel — reemplaza onMount legacy.
    // Corre tras mount y trackea panelElement; cleanup no necesario (style persiste).
    const doc = panelElement?.ownerDocument;
    if (!doc) return;
    const id = 'cypress-api-db-ui-overrides';
    if (doc.getElementById(id)) return;
    const style = doc.createElement('style');
    style.id = id;
    style.textContent = `
        .cadb-pill {
          display: inline-flex !important;
          flex-direction: row !important;
          align-items: center !important;
          justify-content: center !important;
          gap: 4px !important;
          flex-shrink: 0 !important;
          padding: 2px 8px !important;
          height: 20px !important;
          box-sizing: border-box !important;
          border-radius: 99px !important;
          font-size: 10px !important;
          font-weight: 600 !important;
          color: var(--pill-color, #22d3ee) !important;
          background: color-mix(in srgb, var(--pill-color, #22d3ee) 12%, transparent) !important;
          border: 1px solid var(--pill-glow, rgba(255,255,255,0.06)) !important;
          white-space: nowrap !important;
          line-height: 1 !important;
          font-family: 'JetBrains Mono', monospace !important;
        }
        .cadb-pill svg {
          display: inline-block !important;
          width: 11px !important;
          height: 11px !important;
          vertical-align: text-bottom !important;
          margin-bottom: -0.5px !important;
          stroke: currentColor !important;
          stroke-width: 2 !important;
          fill: none !important;
        }
        .cadb-meta-pills {
          display: flex !important;
          flex-direction: row !important;
          align-items: center !important;
          gap: 6px !important;
          flex-shrink: 0 !important;
          height: 100% !important;
        }
        .cadb-pill-duration-fast {
          color: var(--pill-color, #4ade80) !important;
          border-color: var(--pill-glow, rgba(74,222,128,0.4)) !important;
          background: color-mix(in srgb, var(--pill-color, #4ade80) 12%, transparent) !important;
        }
        .cadb-pill-duration-medium {
          color: var(--pill-color, #facc15) !important;
          border-color: var(--pill-glow, rgba(250,204,21,0.4)) !important;
          background: color-mix(in srgb, var(--pill-color, #facc15) 12%, transparent) !important;
        }
        .cadb-pill-duration-slow {
          color: var(--pill-color, #EF4444) !important;
          border-color: var(--pill-glow, rgba(239,68,68,0.4)) !important;
          background: color-mix(in srgb, var(--pill-color, #EF4444) 12%, transparent) !important;
        }
        .retry-badge {
          color: var(--pill-color, #f97316) !important;
          border-color: var(--pill-glow, rgba(249,115,22,0.4)) !important;
          background: color-mix(in srgb, var(--pill-color, #f97316) 12%, transparent) !important;
        }
        .attempt-dots {
          display: flex !important;
          flex-direction: row !important;
          align-items: center !important;
          gap: 4px !important;
          padding: 0 16px !important;
          flex-shrink: 0 !important;
        }
        .attempt-dot {
          width: 6px !important;
          height: 6px !important;
          border-radius: 50% !important;
          flex-shrink: 0 !important;
        }
      `;
    doc.head.appendChild(style);
  });
</script>

<div bind:this={panelElement} class="panel" data-testid="response-panel">
  <div class="response-header">
    <div class="status-group">
      {#if response && statusConfig}
        <span class="status-dot" style="background:{statusConfig.color}; box-shadow: 0 0 6px {statusConfig.glow};"
        ></span>
        <span class="status-code" style="color:{statusConfig.color}; text-shadow: 0 0 8px {statusConfig.glow};">
          {response.status}
        </span>
        <span class="status-text" style="color:{statusConfig.color};">
          {response.statusText}
        </span>
        {#if statusMatches === true}
          <span class="status-match-pill match">✓ status match</span>
        {:else if statusMatches === false}
          <span class="status-match-pill mismatch">✗ exp {expectedStatus}</span>
        {/if}
      {:else}
        <span style="font-size:12px; color:rgba(100,116,139,0.45);">Sin respuesta</span>
      {/if}
    </div>
    {#if response}
      <div class="cadb-meta-pills">
        <div
          class={[
            'cadb-pill',
            {
              'cadb-pill-duration-fast': response.duration < 300,
              'cadb-pill-duration-medium': response.duration >= 300 && response.duration < 1000,
              'cadb-pill-duration-slow': response.duration >= 1000,
            },
          ]}
          style="--pill-color:{getDurationColor(response.duration)}; --pill-glow:{getDurationGlow(response.duration)};"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" />
          </svg>
          <span>{formatDuration(response.duration)}</span>
        </div>
        <div class="cadb-pill" style="--pill-color:{sizeColor}; --pill-glow:{sizeGlow};">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" />
          </svg>
          <span>{formattedSize}</span>
        </div>
        {#if retryCount > 0}
          <div class="cadb-pill retry-badge" style="--pill-color:#f97316; --pill-glow:rgba(249,115,22,0.4);">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M17 2l4 4-4 4" /><path d="M3 11V9a4 4 0 0 1 4-4h14" /><path d="M7 22l-4-4 4-4" /><path
                d="M21 13v2a4 4 0 0 1-4 4H3"
              />
            </svg>
            <span>Retry x{retryCount}</span>
          </div>
        {/if}
      </div>
      {#if attempts.length > 1}
        <div class="attempt-dots">
          {#each attempts as attempt, i (i)}
            <span
              class="attempt-dot"
              style="background:{i === attempts.length - 1 && attempt.status < 300 ? '#4ade80' : '#f97316'};"
            ></span>
          {/each}
        </div>
      {/if}
    {/if}
  </div>
  {#if response}
    {#if displayError}
      <div class="error-wrapper">
        <div class="error-block">
          <span class="error-text">{displayError}</span>
        </div>
      </div>
    {/if}
    <div class="tabs-bar">
      <button
        class={['tab-btn', { active: selectedTab === 'body' }]}
        onclick={() => (selectedTab = 'body')}>Body</button
      >
      <button
        class={['tab-btn', { active: selectedTab === 'headers' }]}
        onclick={() => (selectedTab = 'headers')}>Headers</button
      >
      <button
        class={['tab-btn', { active: selectedTab === 'cookies' }]}
        onclick={() => (selectedTab = 'cookies')}>Cookies</button
      >
    </div>
    <div class="content-area">
      {#if selectedTab === 'body'}
        <CodeBlock data={response.body} comparisonData={rawResponse?.body} expected={expectedBody} format="json" />
      {:else if selectedTab === 'headers'}
        <div class="headers-list">
          {#each Object.entries(response.headers) as [key, value] (key)}
            {const headerStatus = $derived(getHeaderStatus(key))}
            <div
              class={[
                'header-row',
                {
                  'header-match': headerStatus === 'match',
                  'header-mismatch': headerStatus === 'mismatch',
                },
              ]}
            >
              <span class="header-key">{key}</span>
              <span class="header-val">{String(value)}</span>
            </div>
          {/each}
        </div>
      {:else if selectedTab === 'cookies'}
        {#if response.cookies?.length}
          <div class="cookies-wrapper">
            <table class="cookies-table">
              <thead>
                <tr><th>Nombre</th><th>Valor</th><th>Dominio</th><th>Path</th></tr>
              </thead>
              <tbody>
                {#each cookieRows as { cookie: c, key } (key)}
                  {const cookieStatus = $derived(getCookieStatus(c))}
                  <tr
                    class={{
                      'cookie-match': cookieStatus === 'match',
                      'cookie-mismatch': cookieStatus === 'mismatch',
                    }}
                  >
                    <td class="cookie-name">{c.name}</td>
                    <td class="cookie-val">{c.value}</td>
                    <td class="cookie-meta">{c.domain || '—'}</td>
                    <td class="cookie-meta">{c.path || '—'}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {:else}
          <div class="empty-state"><span class="empty-text">Sin cookies</span></div>
        {/if}
      {/if}
    </div>
  {:else if displayError}
    <div class="content-area">
      <div class="error-block">
        <span class="error-text">{displayError}</span>
      </div>
    </div>
  {:else}
    <div class="empty-state">
      <span class="empty-icon"><Icon name="wifi" size={36} color="#64748b" /></span>
      <span class="empty-text">Esperando respuesta</span>
    </div>
  {/if}
</div>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    flex: 1 1 0;
    min-height: 0;
    min-width: 0;
    height: 100%;
    max-height: 100%;
    background: #080c14;
    border-radius: 10px;
    border: 1px solid rgba(255, 255, 255, 0.06);
    overflow: hidden;
    box-sizing: border-box;
    isolation: isolate;
    position: relative;
    contain: none;
    box-shadow:
      0 4px 16px rgba(0, 0, 0, 0.35),
      0 0 0 1px rgba(255, 255, 255, 0.04);
    font-family: 'SF Mono', 'Fira Code', 'JetBrains Mono', Consolas, Monaco, monospace;
  }
  .response-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 16px;
    min-height: 48px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.06);
    background: rgba(0, 0, 0, 0.2);
    flex-shrink: 0;
    gap: 12px;
    overflow: hidden;
  }
  .status-group {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    white-space: nowrap;
    flex: 1;
    min-width: 0;
    overflow: hidden;
  }
  .status-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
    animation: pulse 2.2s ease-in-out infinite;
  }
  @keyframes pulse {
    0%,
    100% {
      opacity: 1;
      transform: scale(1);
    }
    50% {
      opacity: 0.35;
      transform: scale(0.75);
    }
  }
  .status-code {
    font-family: 'JetBrains Mono', monospace;
    font-size: 16px;
    font-weight: 700;
    letter-spacing: 0.04em;
    white-space: nowrap;
  }
  .status-text {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    opacity: 0.55;
    white-space: nowrap;
  }
  .status-match-pill {
    display: inline-flex;
    align-items: center;
    font-size: 9.5px;
    font-weight: 700;
    line-height: 1;
    padding: 2px 7px;
    border-radius: 99px;
    letter-spacing: 0.02em;
    font-family: inherit;
    white-space: nowrap;
  }
  .status-match-pill.match {
    color: #4ade80;
    background: rgba(74, 222, 128, 0.12);
    border: 1px solid rgba(74, 222, 128, 0.25);
  }
  .status-match-pill.mismatch {
    color: #f87171;
    background: rgba(239, 68, 68, 0.14);
    border: 1px solid rgba(239, 68, 68, 0.25);
  }
  .tabs-bar {
    display: flex;
    gap: 2px;
    height: 40px;
    padding: 0 12px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.05);
    background: rgba(0, 0, 0, 0.15);
    flex-shrink: 0;
  }
  .tab-btn {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 50px;
    height: 100%;
    padding: 0 10px;
    border-radius: 5px;
    font-size: 11.5px;
    font-weight: 600;
    letter-spacing: 0.04em;
    color: rgba(100, 116, 139, 0.8);
    background: transparent;
    border: none;
    cursor: pointer;
    transition: all 0.18s;
    font-family: inherit;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .tab-btn:hover:not(.active) {
    color: #94a3b8;
    background: rgba(255, 255, 255, 0.04);
  }
  .tab-btn.active {
    color: #00d4ff;
    background: rgba(0, 212, 255, 0.08);
  }
  .tab-btn.active::after {
    content: '';
    position: absolute;
    bottom: 0;
    left: 50%;
    transform: translateX(-50%);
    width: 60%;
    height: 2px;
    background: #00d4ff;
    border-radius: 2px 2px 0 0;
    box-shadow: 0 0 8px #00d4ff;
  }
  .content-area {
    flex: 0 1 auto;
    height: auto;
    min-height: 0;
    min-width: 0;
    overflow: hidden;
    padding: 14px;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
  }
  .headers-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    overflow: auto;
    flex: 1 1 auto;
    min-height: 0;
    min-width: 0;
    max-height: min(45dvh, 400px);
    scrollbar-width: thin;
    scrollbar-color: rgba(0, 212, 255, 0.35) transparent;
    overscroll-behavior: contain;
  }
  .headers-list::-webkit-scrollbar {
    width: 6px;
    height: 6px;
  }
  .headers-list::-webkit-scrollbar-track {
    background: rgba(255, 255, 255, 0.04);
    border-radius: 3px;
  }
  .headers-list::-webkit-scrollbar-thumb {
    background: rgba(0, 212, 255, 0.35);
    border-radius: 3px;
  }
  .headers-list::-webkit-scrollbar-thumb:hover {
    background: rgba(0, 212, 255, 0.6);
  }
  .header-row {
    display: grid;
    grid-template-columns: minmax(160px, 220px) 1fr;
    gap: 8px;
    padding: 6px 10px;
    border-radius: 5px;
    transition: background 0.15s;
    border-left: 2px solid transparent;
  }
  .header-row:hover {
    background: rgba(255, 255, 255, 0.03);
  }
  .header-row.header-match {
    background: rgba(74, 222, 128, 0.08);
    border-left-color: #4ade80;
  }
  .header-row.header-match .header-key {
    color: #4ade80;
  }
  .header-row.header-match .header-val {
    color: #86efac;
  }
  .header-row.header-mismatch {
    background: rgba(239, 68, 68, 0.1);
    border-left-color: #ef4444;
  }
  .header-row.header-mismatch .header-key {
    color: #f87171;
  }
  .header-row.header-mismatch .header-val {
    color: #fca5a5;
  }
  .header-key {
    font-family: 'JetBrains Mono', monospace;
    color: #7dd3fc;
    font-size: 11.5px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .header-val {
    font-family: 'JetBrains Mono', monospace;
    color: #94a3b8;
    font-size: 11.5px;
    word-break: break-all;
  }
  .cookies-wrapper {
    flex: 1 1 auto;
    min-height: 0;
    min-width: 0;
    overflow: auto;
    max-height: min(45dvh, 400px);
    scrollbar-width: thin;
    scrollbar-color: rgba(0, 212, 255, 0.35) transparent;
    overscroll-behavior: contain;
  }
  .cookies-wrapper::-webkit-scrollbar {
    width: 6px;
    height: 6px;
  }
  .cookies-wrapper::-webkit-scrollbar-track {
    background: rgba(255, 255, 255, 0.04);
    border-radius: 3px;
  }
  .cookies-wrapper::-webkit-scrollbar-thumb {
    background: rgba(0, 212, 255, 0.35);
    border-radius: 3px;
  }
  .cookies-wrapper::-webkit-scrollbar-thumb:hover {
    background: rgba(0, 212, 255, 0.6);
  }
  .cookies-table {
    width: 100%;
    border-collapse: separate;
    border-spacing: 0;
    font-size: 12px;
  }
  .cookies-table thead th {
    text-align: left;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: rgba(100, 116, 139, 0.55);
    padding: 6px 10px 10px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.05);
  }
  .cookies-table tbody td {
    padding: 8px 10px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.03);
    font-family: 'JetBrains Mono', monospace;
    font-size: 11.5px;
    transition: background 0.15s;
  }
  .cookies-table tbody tr:hover td {
    background: rgba(255, 255, 255, 0.025);
  }
  .cookies-table tbody tr.cookie-match td {
    background: rgba(74, 222, 128, 0.08);
  }
  .cookies-table tbody tr.cookie-match .cookie-name {
    color: #4ade80;
  }
  .cookies-table tbody tr.cookie-match .cookie-val {
    color: #86efac;
  }
  .cookies-table tbody tr.cookie-mismatch td {
    background: rgba(239, 68, 68, 0.1);
  }
  .cookies-table tbody tr.cookie-mismatch .cookie-name {
    color: #f87171;
  }
  .cookies-table tbody tr.cookie-mismatch .cookie-val {
    color: #fca5a5;
  }
  .cookie-name {
    color: #7dd3fc;
    font-weight: 600;
  }
  .cookie-val {
    color: #86efac;
  }
  .cookie-meta {
    color: rgba(100, 116, 139, 0.65);
  }
  .error-wrapper {
    padding: 14px 14px 0;
    flex-shrink: 0;
    box-sizing: border-box;
  }
  .error-block {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px;
    background: rgba(239, 68, 68, 0.1);
    border: 1px solid rgba(239, 68, 68, 0.2);
    border-radius: 8px;
    color: #ef4444;
    font-size: 12px;
  }
  .error-text {
    word-break: break-all;
  }
  .empty-state {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    color: rgba(100, 116, 139, 0.5);
  }
  .empty-icon {
    display: inline-flex;
    align-items: center;
    opacity: 0.25;
  }
  .empty-icon :global(svg) {
    width: 36px;
    height: 36px;
    filter: grayscale(1);
  }
  .empty-text {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.1em;
    text-transform: uppercase;
  }
</style>
