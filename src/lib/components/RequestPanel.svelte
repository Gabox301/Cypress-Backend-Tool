<script lang="ts">
  import type { ApiRequest } from '$lib/types';
  import { redactApiRequest } from '$lib/utils/redaction';
  import CodeBlock from './CodeBlock.svelte';
  import Icon from './Icon.svelte';
  import TitlePanel from './TitlePanel.svelte';
  interface Props {
    request: ApiRequest | null;
    selectedTab?: string;
    onTabChange?: (tab: string) => void;
    hideCredentials?: boolean;
    hideCredentialsOptions?: {
      headers: boolean;
      auth: boolean;
      body: boolean;
      query: boolean;
    };
  }
  let {
    request = null,
    selectedTab: controlledTab,
    onTabChange,
    hideCredentials = false,
    hideCredentialsOptions = { headers: true, auth: true, body: true, query: true },
  }: Props = $props();
  let internalTab = $state<string>('body');
  let selectedTab = $derived(controlledTab ?? internalTab);
  let displayRequest = $derived.by(() =>
    request ? redactApiRequest(request, { hideCredentials, hideCredentialsOptions }) : null,
  );
  let method = $derived(displayRequest?.method || 'GET');
  let url = $derived(displayRequest?.url || '');
  let maskedHeaders = $derived(displayRequest?.headers);
  let maskedAuth = $derived(displayRequest?.auth);
  let maskedBody = $derived(displayRequest?.body);
  let maskedQs = $derived(displayRequest?.qs);
  function handleTabChange(tab: string) {
    if (controlledTab === undefined) internalTab = tab;
    onTabChange?.(tab);
  }
  const tabs = [
    { id: 'body', label: 'Body' },
    { id: 'query', label: 'Query' },
    { id: 'headers', label: 'Headers' },
    { id: 'auth', label: 'Auth' },
    { id: 'curl', label: 'cURL' },
  ] as const;
  /** Palabra entrecomillada para shell POSIX: `'` se cierra y re-abre (`'\''`). */
  function shellQuote(value: string): string {
    return `'${value.replace(/'/g, "'\\''")}'`;
  }
  /** `qs` serializado como query string (mismo nombre repetido no aplica: `qs` es un mapa). */
  function queryString(qs: Record<string, string> | undefined): string {
    if (!qs) return '';
    return Object.entries(qs)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
      .join('&');
  }
  /** El cURL debe reproducir la llamada: `qs` viaja en la URL, antes del fragment. */
  function withQueryString(urlString: string, qs: Record<string, string> | undefined): string {
    const params = queryString(qs);
    if (!params) return urlString;
    const hashIndex = urlString.indexOf('#');
    const base = hashIndex === -1 ? urlString : urlString.slice(0, hashIndex);
    const fragment = hashIndex === -1 ? '' : urlString.slice(hashIndex);
    return `${base}${base.includes('?') ? '&' : '?'}${params}${fragment}`;
  }
  let curlCommand = $derived.by(() => {
    if (!displayRequest || selectedTab !== 'curl') return '';
    const headersPart = displayRequest.headers
      ? Object.entries(displayRequest.headers)
          .map(([k, v]) => `-H ${shellQuote(`${k}: ${v}`)}`)
          .join(' \\\n     ')
      : '';
    const authPart = displayRequest.auth
      ? `-u ${shellQuote(`${displayRequest.auth.username}:${displayRequest.auth.password}`)}`
      : '';
    // Falsy pero válido (`false`, `0`, `""`) sigue siendo payload: solo
    // `undefined`/`null` significan "sin body".
    const body = displayRequest.body;
    const bodyPart =
      body === undefined || body === null
        ? ''
        : `-d ${shellQuote(typeof body === 'string' ? body : JSON.stringify(body))}`;
    const tail = [headersPart, authPart, bodyPart]
      .filter((part) => part.length > 0)
      .map((part) => ` \\\n     ${part}`)
      .join('');
    const curlUrl = withQueryString(url, displayRequest.qs);
    return `curl -X ${method} ${shellQuote(curlUrl)}${tail}`;
  });
</script>

<div class="panel" data-testid="request-panel">
  <TitlePanel {method} {url} />
  {#if request}
    <div class="tabs-bar">
      {#each tabs as tab (tab.id)}
        <button
          class={['tab-btn', { active: selectedTab === tab.id }]}
          onclick={() => handleTabChange(tab.id)}
        >
          {tab.label}
        </button>
      {/each}
    </div>
    <div class="content-area">
      {#if selectedTab === 'body'}
        {#if maskedBody != null}
          <CodeBlock data={maskedBody} />
        {:else}
          <div class="empty-tab"><span class="empty-text">Sin body</span></div>
        {/if}
      {:else if selectedTab === 'query'}
        {#if maskedQs && Object.keys(maskedQs).length > 0}
          <CodeBlock data={maskedQs} />
        {:else}
          <div class="empty-tab"><span class="empty-text">Sin query params</span></div>
        {/if}
      {:else if selectedTab === 'headers'}
        {#if maskedHeaders && Object.keys(maskedHeaders).length > 0}
          <CodeBlock data={maskedHeaders} />
        {:else}
          <div class="empty-tab"><span class="empty-text">Sin headers</span></div>
        {/if}
      {:else if selectedTab === 'auth'}
        {#if maskedAuth && Object.keys(maskedAuth).length > 0}
          <CodeBlock data={maskedAuth} />
        {:else}
          <div class="empty-tab"><span class="empty-text">Sin auth</span></div>
        {/if}
      {:else if selectedTab === 'curl'}
        <CodeBlock format="bash" data={curlCommand} />
      {/if}
    </div>
  {:else}
    <div class="empty-state">
      <span class="empty-icon"><Icon name="zap" size={36} color="#64748b" /></span>
      <span class="empty-text">Selecciona una solicitud</span>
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
    overflow: visible;
    padding: 14px;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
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
  .empty-tab {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    color: rgba(100, 116, 139, 0.5);
  }
</style>
