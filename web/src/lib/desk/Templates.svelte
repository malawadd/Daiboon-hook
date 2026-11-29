<script>
  import { onMount } from 'svelte';
  import Pairs from './Pairs.svelte';
  import { api, command, fields, textDate, url } from './client.js';
  import { termPairs } from './commission.js';
  let { params } = $props();
  let templates = $state([]);
  let template = $state(null);
  let source = $state(null);
  let error = $state('');
  let busy = $state(false);

  async function run(task) {
    busy = true;
    error = '';
    try {
      await task();
    } catch (err) {
      error = err.message;
    } finally {
      busy = false;
    }
  }
  onMount(() =>
    run(async () => {
      templates = (await api('issuer-templates')).templates;
      if (params.has('source')) {
        source = await api('commission', { params: { id: params.get('source') } });
        if (params.has('revision') && Number(params.get('revision')) !== source.revision) {
          source = null;
          throw new Error('The commission changed. Open its latest revision before saving the terms.');
        }
      } else if (params.has('id') || templates.length) {
        template = await api('issuer-template', {
          params: { id: params.get('id') || templates[0].id, version: params.get('version') },
        });
      }
    }),
  );
  function save(event, operation) {
    const { label } = fields(event);
    return run(async () => {
      const identity =
        operation === 'save'
          ? { source_id: source.id, source_revision: source.revision }
          : { id: template.id, version: template.version };
      const result = await command(`issuer-template-${operation}`, { ...identity, label });
      location.assign(url('templates', { id: result.id, version: result.version }));
    });
  }
</script>

<header class="d-head">
  <div>

    <h1>Issuer templates</h1>
    <p>Reuse terms for a new request or preserve a revised set of terms as a new version.</p>
  </div>
  <a class="d-btn d-secondary" href={url('commission')}>Commission a market</a>
</header>
{#if error}<p class="d-notice" data-error="true" role="alert">{error}</p>{/if}
<div class="d-split">
  <div class="d-stack">
    {#if source}
      <section class="d-panel">
        <h2>Save commissioning terms</h2>
        <p>{source.request.title} · revision {source.revision}</p>
        <Pairs rows={termPairs(source.request)} />
        <form onsubmit={(event) => save(event, 'save')}>
          <label>
            Template label<input name="label" value={source.request.title} required maxlength="100" />
          </label><button disabled={busy}>Save template</button>
        </form>
      </section>
    {:else if template}
      <section class="d-panel">
        <div class="d-row d-between">
          <h2>{template.label}</h2>
          <span class="d-pill">Version {template.version}</span>
        </div>
        <label>
          Template version<select
            value={template.version}
            onchange={(event) =>
              location.assign(url('templates', { id: template.id, version: event.currentTarget.value }))}
          >
            {#each template.versions as version}<option value={version.version}>
                Version {version.version} · {version.label}
              </option>{/each}
          </select>
        </label>
        <small>Saved {textDate(template.created_at)}</small><Pairs rows={termPairs(template.terms)} />
        <div class="d-row">
          <a class="d-btn" href={url('commission', { template: template.id, version: template.version })}>
            Start request from this version
          </a>{#if template.versions[0].version === template.version}<a
              class="d-btn d-secondary"
              href={url('commission', { template: template.id, version: template.version, mode: 'revise' })}
            >
              Revise terms
            </a>{/if}
        </div>
        <form onsubmit={(event) => save(event, 'duplicate')}>
          <label>
            Duplicate as<input
              name="label"
              value={`${template.label.slice(0, 94)} copy`}
              required
              maxlength="100"
            />
          </label><button class="d-secondary" disabled={busy}>Duplicate template</button>
        </form>
        <details>
          <summary>Version provenance</summary>
          <pre>{JSON.stringify(
              { terms_sha256: template.terms_sha256, origin: template.origin },
              null,
              2,
            )}</pre>
        </details>
      </section>
      {#if template.requests.length}<section class="d-panel">
          <h2>Requests using this version</h2>
          {#each template.requests as entry}<a href={url('commission', { id: entry.request_id })}>
              Open commission · {textDate(entry.created_at)}
            </a>{/each}
        </section>{/if}
    {:else}<p class="d-empty">
        {busy
          ? 'Loading templates…'
          : 'Save the terms from any commissioning record to start your template library.'}
      </p>{/if}
  </div>
  <aside class="d-panel">
    <h2>Saved templates</h2>
    <div class="d-stack d-list">
      {#each templates as item (item.id)}<div>
          <a href={url('templates', { id: item.id, version: item.version })}>{item.label}</a>
          <p><small>Version {item.version}</small></p>
        </div>{:else}<p class="d-muted">No saved templates.</p>{/each}
    </div>
  </aside>
</div>
