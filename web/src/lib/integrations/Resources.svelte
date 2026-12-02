<script>
  const groups = [
    [
      'Work with Daiboon',
      [
        ['Role and workflow guide', '/guide.html'],
        ['HTTP API integration guide', '/integrate.html'],
        ['Issuer API client', '/issuer_client.py'],
        ['Supplier signing kit', '/downloads/supplier-kit.zip'],
        ['Customer wallet kit', '/downloads/customer-wallet.zip'],
        ['Buyer pilot terms', '/downloads/pilot-terms.md'],
      ],
    ],
    [
      'Review the evidence',
      [
        ['Market rights and alternatives', '/downloads/market-rights.json'],
        ['Original fork receipts', '/downloads/fork-receipts.zip'],
        ['Commissioning evidence reader', '/downloads/evidence-reader.html'],
        ['Registered buyer example', '/buyer-trial-private.json'],
        ['Original litepaper', '/downloads/litepaper.pdf'],
        ['Grant dossier', '/downloads/grant-dossier.pdf'],
        ['Development charter', '/downloads/charter.json'],
      ],
    ],
  ];
</script>

<div class="content">
  <header class="page-heading">
    <div>
      <h1 data-tour="desk-resources-title">Resources</h1>
      <p class="intro">The clients, guides, and original evidence that accompany the platform.</p>
    </div>
  </header>
  <div class="pair-grid">
    {#each groups as [title, links]}<section class="paper-panel">
        <h2>{title}</h2>
        {#each links as [name, href]}<a class="resource-link" {href} data-sveltekit-reload>
            {name}<span aria-hidden="true">↗</span>
          </a>{/each}
      </section>{/each}
  </div>
</div>

<style>
  .resource-link {
    display: flex;
    justify-content: space-between;
    text-decoration: none;
    border-top: 1px solid var(--line);
    padding: 12px 0;
  }
  .resource-link:hover {
    text-decoration: underline;
  }
</style>
