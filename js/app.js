(() => {
  const XAO_MEMBERSHIP = {
    issuer: 'rMFNnkPvDmsBVriFh3QRMMRKaVHsSuChdg',
    taxon: 1,
    label: 'XAO DAO membership'
  };

  const els = {
    form: document.getElementById('snapshotForm'),
    endpoint: document.getElementById('endpoint'),
    fetchBtn: document.getElementById('fetchBtn'),
    cancelBtn: document.getElementById('cancelBtn'),
    status: document.getElementById('status'),
    statusText: document.getElementById('statusText'),
    statusMeta: document.getElementById('statusMeta'),
    progressBar: document.getElementById('progressBar'),
    log: document.getElementById('log'),
    results: document.getElementById('results'),
    summary: document.getElementById('summary'),
    snapshotTime: document.getElementById('snapshotTime'),
    exportPreviews: document.getElementById('exportPreviews'),
    dlHoldersJson: document.getElementById('dlHoldersJson'),
    dlHoldersTxt: document.getElementById('dlHoldersTxt'),
    dlNftIdsTxt: document.getElementById('dlNftIdsTxt'),
    dlRawJson: document.getElementById('dlRawJson')
  };

  const PREVIEW_CHAR_LIMIT = 12000;

  let cancelRequested = false;
  let lastSnapshot = null;

  function decodeUri(hex) {
    if (!hex) return null;
    try {
      const bytes = new Uint8Array(hex.match(/.{1,2}/g).map((b) => parseInt(b, 16)));
      return new TextDecoder().decode(bytes);
    } catch {
      return null;
    }
  }

  function stamp() {
    return new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
  }

  function setBusy(busy) {
    els.fetchBtn.disabled = busy;
    els.cancelBtn.hidden = !busy;
    els.endpoint.disabled = busy;
  }

  function showStatus() {
    els.status.hidden = false;
  }

  function setProgress(pct) {
    els.progressBar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  }

  function setStatus(text, meta = '') {
    els.statusText.textContent = text;
    els.statusMeta.textContent = meta;
  }

  function clearLog() {
    els.log.textContent = '';
  }

  function logLine(msg) {
    const line = `[${new Date().toLocaleTimeString()}] ${msg}`;
    els.log.textContent += (els.log.textContent ? '\n' : '') + line;
    els.log.scrollTop = els.log.scrollHeight;
  }

  function downloadBlob(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function assertXrpl() {
    if (typeof xrpl === 'undefined' || !xrpl.Client) {
      throw new Error('xrpl library failed to load from CDN');
    }
  }

  async function fetchAllNfts(client, issuer, taxon) {
    const request = {
      command: 'nfts_by_issuer',
      issuer,
      limit: 400,
      nft_taxon: taxon
    };

    const allNFTs = [];
    let marker;
    let pageCount = 0;

    do {
      if (cancelRequested) throw new Error('Cancelled');
      pageCount += 1;
      if (marker) request.marker = marker;

      const response = await client.request(request);
      const nfts = response.result.nfts || [];
      allNFTs.push(...nfts);
      marker = response.result.marker;

      logLine(`Page ${pageCount}: ${nfts.length} NFTs (total ${allNFTs.length})`);
      setStatus('Fetching NFTs by issuer...', `page ${pageCount}`);
      setProgress(Math.min(40, pageCount * 4));
    } while (marker);

    return allNFTs;
  }

  async function buildHolders(client, issuer, allNFTs) {
    const holderMap = new Map();
    let processed = 0;
    let errors = 0;
    let nftInfoLookups = 0;
    const start = Date.now();
    const missingOwner = allNFTs.filter((nft) => !nft.owner).length;

    if (missingOwner === 0) {
      logLine('Using owner from nfts_by_issuer (no nft_info lookups needed).');
    } else {
      logLine(`Owner missing on ${missingOwner} NFTs; falling back to nft_info.`);
    }

    for (const nft of allNFTs) {
      if (cancelRequested) throw new Error('Cancelled');
      processed += 1;

      try {
        let owner = nft.owner;
        if (!owner) {
          nftInfoLookups += 1;
          const info = await client.request({
            command: 'nft_info',
            nft_id: nft.nft_id
          });
          owner = info.result.owner;
        }

        if (!owner) {
          throw new Error('Owner unresolved');
        }

        if (!holderMap.has(owner)) holderMap.set(owner, []);
        holderMap.get(owner).push({
          NFTokenID: nft.nft_id,
          nft_serial: nft.nft_serial,
          uri: decodeUri(nft.uri),
          flags: nft.flags,
          transfer_fee: nft.transfer_fee
        });
      } catch (err) {
        errors += 1;
        if (errors <= 5) {
          logLine(`Error for ${nft.nft_id}: ${err.message || err}`);
        }
      }

      if (processed % 100 === 0 || processed === allNFTs.length) {
        const elapsed = ((Date.now() - start) / 1000).toFixed(1);
        const pct = 40 + (processed / Math.max(allNFTs.length, 1)) * 55;
        setProgress(pct);
        setStatus('Building holder map...', `${processed}/${allNFTs.length}`);
        logLine(`Processed ${processed}/${allNFTs.length} (${elapsed}s)`);
      }
    }

    logLine(`Done processing (${nftInfoLookups} nft_info lookups, ${errors} errors)`);
    return { holderMap, errors };
  }

  function toSnapshot(issuer, taxon, allNFTs, holderMap, collectionName = null, unresolvedCount = 0) {
    const now = new Date();
    const holders = [];

    for (const [address, nfts] of holderMap.entries()) {
      holders.push({
        address,
        count: nfts.length,
        isIssuer: address === issuer,
        nfts
      });
    }

    holders.sort((a, b) => b.count - a.count);
    const externalHolders = holders.filter((h) => !h.isIssuer);
    const heldByIssuer = holderMap.get(issuer)?.length || 0;
    const resolvedCount = holders.reduce((sum, h) => sum + h.count, 0);
    const snapshotId = stamp();

    const holdersPayload = {
      issuer,
      taxon,
      collectionName,
      totalNFTs: allNFTs.length,
      uniqueHolders: holders.length,
      heldByIssuer,
      heldByOthers: resolvedCount - heldByIssuer,
      externalHolders: externalHolders.length,
      unresolvedCount,
      holders,
      timestamp: now.toISOString(),
      snapshotId
    };

    const rawPayload = {
      issuer,
      taxon,
      collectionName,
      total: allNFTs.length,
      nfts: allNFTs,
      timestamp: now.toISOString()
    };

    let simpleList = '';
    holders.forEach((holder) => {
      const label = holder.isIssuer ? ' (ISSUER)' : '';
      simpleList += `${holder.address}${label}: ${holder.count}\n`;
    });

    const nftIdList = allNFTs
      .map((nft) => nft.nft_id)
      .filter(Boolean)
      .join('\n');
    const nftIdListText = nftIdList ? `${nftIdList}\n` : '';

    return { holdersPayload, rawPayload, simpleList, nftIdListText, externalHolders };
  }

  const IPFS_GATEWAYS = [
    'https://gateway.pinata.cloud/ipfs/',
    'https://ipfs.io/ipfs/',
    'https://dweb.link/ipfs/',
    'https://nftstorage.link/ipfs/'
  ];

  function ipfsPath(uri) {
    const trimmed = String(uri || '').trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('ipfs://')) {
      return trimmed.replace(/^ipfs:\/\//, '').replace(/^ipfs\//, '');
    }
    if (trimmed.startsWith('Qm') || trimmed.startsWith('bafy')) return trimmed;
    return null;
  }

  function metadataUrls(uri) {
    const trimmed = String(uri || '').trim();
    if (!trimmed) return [];

    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      return [trimmed];
    }

    const path = ipfsPath(trimmed);
    if (!path) return [];
    return IPFS_GATEWAYS.map((gateway) => `${gateway}${path}`);
  }

  function pickCollectionName(meta) {
    if (!meta || typeof meta !== 'object') return null;

    const candidates = [
      meta.collection?.name,
      typeof meta.collection === 'string' ? meta.collection : null,
      meta.collection_name,
      meta.collectionName,
      meta.collection_info?.name,
      meta.project?.name,
      meta.series
    ];

    for (const value of candidates) {
      if (typeof value === 'string') {
        const cleaned = value.trim();
        if (cleaned) return cleaned;
      }
    }

    return null;
  }

  async function resolveCollectionName(allNFTs) {
    const withUri = allNFTs
      .map((nft) => decodeUri(nft.uri) || nft.uri)
      .filter((uri) => typeof uri === 'string' && uri.trim());

    const unique = [...new Set(withUri)].slice(0, 4);
    if (!unique.length) {
      logLine('No NFT URIs available for collection name lookup.');
      return null;
    }

    logLine('Checking metadata for collection name...');

    for (const uri of unique) {
      if (cancelRequested) return null;
      const urls = metadataUrls(uri);
      if (!urls.length) continue;

      for (const url of urls) {
        if (cancelRequested) return null;
        try {
          const controller = new AbortController();
          const timer = window.setTimeout(() => controller.abort(), 8000);
          const response = await fetch(url, {
            signal: controller.signal,
            headers: { Accept: 'application/json,text/plain,*/*' }
          });
          window.clearTimeout(timer);

          if (!response.ok) continue;

          const contentType = response.headers.get('content-type') || '';
          let meta;
          if (contentType.includes('json') || url.includes('.json')) {
            meta = await response.json();
          } else {
            const text = await response.text();
            meta = JSON.parse(text);
          }

          const name = pickCollectionName(meta);
          if (name) {
            logLine(`Collection name: ${name}`);
            return name;
          }
        } catch {
          // try next gateway / URI
        }
      }
    }

    logLine('Could not resolve a collection name from NFT metadata.');
    return null;
  }

  function formatNumber(n) {
    return Number(n).toLocaleString();
  }

  function formatSnapshotTime(iso) {
    try {
      return new Date(iso).toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short'
      });
    } catch {
      return iso;
    }
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderSummary(payload) {
    els.snapshotTime.textContent = formatSnapshotTime(payload.timestamp);

    els.summary.innerHTML = `
      <table class="compact-table kpi-table">
        <thead>
          <tr>
            <th scope="col">Total NFTs</th>
            <th scope="col">Unique holders</th>
            <th scope="col">Held by issuer</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td class="value-strong">${formatNumber(payload.totalNFTs)}</td>
            <td class="value-strong">${formatNumber(payload.uniqueHolders)}</td>
            <td class="value-strong">${formatNumber(payload.heldByIssuer)}</td>
          </tr>
        </tbody>
      </table>
    `;
  }

  function buildExportTexts(snapshot) {
    return {
      holdersJson: JSON.stringify(snapshot.holdersPayload, null, 2),
      holdersTxt: snapshot.simpleList || '',
      nftsJson: JSON.stringify(snapshot.rawPayload, null, 2),
      nftsTxt: snapshot.nftIdListText || ''
    };
  }

  function previewSnippet(text) {
    if (!text) return '(empty)';
    if (text.length <= PREVIEW_CHAR_LIMIT) return text;
    return `${text.slice(0, PREVIEW_CHAR_LIMIT)}\n\n… truncated preview. Copy full or download for the complete file.`;
  }

  function formatBytes(charCount) {
    const bytes = new Blob([typeof charCount === 'string' ? charCount : ' '.repeat(charCount)]).size;
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function renderExportPreviews(snapshot) {
    const texts = buildExportTexts(snapshot);
    snapshot.exportTexts = texts;

    els.exportPreviews.querySelectorAll('.preview-panel').forEach((panel) => {
      const key = panel.dataset.export;
      const full = texts[key] || '';
      const previewEl = panel.querySelector('[data-preview]');
      const metaEl = panel.querySelector('[data-meta]');
      previewEl.textContent = previewSnippet(full);
      const truncated = full.length > PREVIEW_CHAR_LIMIT;
      metaEl.textContent = truncated
        ? `${formatBytes(full)} · preview truncated`
        : `${formatBytes(full)} · full preview`;
    });
  }

  async function copyExport(key, button) {
    if (!lastSnapshot?.exportTexts?.[key]) return;
    const text = lastSnapshot.exportTexts[key];
    try {
      await navigator.clipboard.writeText(text);
      const previous = button.textContent;
      button.textContent = 'Copied';
      window.setTimeout(() => {
        button.textContent = previous;
      }, 1400);
    } catch (err) {
      logLine(`Copy failed: ${err.message || err}`);
      button.textContent = 'Copy failed';
      window.setTimeout(() => {
        button.textContent = 'Copy full';
      }, 1600);
    }
  }

  function endpointOrder(preferred) {
    const all = Array.from(els.endpoint.options).map((opt) => opt.value);
    return [preferred, ...all.filter((url) => url !== preferred)];
  }

  function errorMessage(err) {
    return err?.data?.error_message || err?.data?.error || err?.message || String(err);
  }

  function shouldFailover(err) {
    if (cancelRequested) return false;
    const message = errorMessage(err);
    if (message === 'Cancelled') return false;
    return true;
  }

  async function runOnEndpoint(issuer, taxon, endpoint) {
    setStatus('Connecting...', endpoint);
    logLine(`Connecting to ${endpoint}`);
    setProgress(2);

    const client = new xrpl.Client(endpoint);

    try {
      await client.connect();
      logLine(`Connected to ${endpoint}`);
      setProgress(8);

      logLine(`Issuer: ${issuer}`);
      logLine(`Taxon: ${taxon}`);

      const allNFTs = await fetchAllNfts(client, issuer, taxon);
      logLine(`Total NFTs found: ${allNFTs.length}`);

      if (allNFTs.length === 0) {
        setStatus('No NFTs found', endpoint);
        setProgress(100);
        logLine('Nothing to aggregate.');
        return { empty: true };
      }

      const { holderMap, errors } = await buildHolders(client, issuer, allNFTs);

      setStatus('Resolving collection name...', endpoint);
      const collectionName = (await resolveCollectionName(allNFTs)) || XAO_MEMBERSHIP.label;

      const snapshot = toSnapshot(issuer, taxon, allNFTs, holderMap, collectionName, errors);
      lastSnapshot = snapshot;

      renderSummary(snapshot.holdersPayload);
      renderExportPreviews(snapshot);
      els.results.hidden = false;

      setProgress(100);
      setStatus('Complete', `${snapshot.holdersPayload.totalNFTs} NFTs`);
      logLine(`Snapshot ready via ${endpoint}. Download or expand previews to inspect.`);
      return { ok: true };
    } finally {
      try {
        if (client.isConnected()) await client.disconnect();
      } catch {
        // disconnect can fail if the socket already dropped
      }
    }
  }

  async function runSnapshot(preferredEndpoint) {
    assertXrpl();
    cancelRequested = false;
    lastSnapshot = null;
    els.results.hidden = true;
    els.statusText.classList.remove('error-text');
    showStatus();
    clearLog();
    setBusy(true);

    const issuer = XAO_MEMBERSHIP.issuer;
    const taxon = XAO_MEMBERSHIP.taxon;

    try {
      const endpoints = endpointOrder(preferredEndpoint);
      const failures = [];

      for (let i = 0; i < endpoints.length; i += 1) {
        if (cancelRequested) throw new Error('Cancelled');
        const endpoint = endpoints[i];

        try {
          const result = await runOnEndpoint(issuer, taxon, endpoint);
          if (result?.ok || result?.empty) {
            if (els.endpoint.value !== endpoint) {
              els.endpoint.value = endpoint;
              logLine(`Switched active endpoint to ${endpoint}`);
            }
            return;
          }
        } catch (err) {
          const message = errorMessage(err);
          failures.push(`${endpoint}: ${message}`);
          logLine(`Error on ${endpoint}: ${message}`);

          if (!shouldFailover(err)) throw err;

          const next = endpoints[i + 1];
          if (!next) break;

          logLine(`Trying fallback endpoint ${next}...`);
          setStatus('Retrying...', next);
          setProgress(2);
        }
      }

      setStatus('Failed', '');
      els.statusText.classList.add('error-text');
      logLine('All Clio endpoints failed.');
      failures.forEach((line) => logLine(`  ${line}`));
    } catch (err) {
      const message = errorMessage(err);
      setStatus(message === 'Cancelled' ? 'Cancelled' : 'Failed', '');
      if (message !== 'Cancelled') els.statusText.classList.add('error-text');
      logLine(`Error: ${message}`);
    } finally {
      setBusy(false);
    }
  }

  els.form.addEventListener('submit', (event) => {
    event.preventDefault();
    runSnapshot(els.endpoint.value);
  });

  els.cancelBtn.addEventListener('click', () => {
    cancelRequested = true;
    logLine('Cancel requested...');
    setStatus('Cancelling...', '');
  });

  els.exportPreviews.addEventListener('click', (event) => {
    const button = event.target.closest('[data-copy]');
    if (!button) return;
    const panel = button.closest('.preview-panel');
    if (!panel) return;
    copyExport(panel.dataset.export, button);
  });

  els.dlHoldersJson.addEventListener('click', () => {
    if (!lastSnapshot) return;
    const id = lastSnapshot.holdersPayload.snapshotId;
    const body = lastSnapshot.exportTexts?.holdersJson
      || JSON.stringify(lastSnapshot.holdersPayload, null, 2);
    downloadBlob(`xao-holders-${id}.json`, body, 'application/json');
  });

  els.dlHoldersTxt.addEventListener('click', () => {
    if (!lastSnapshot) return;
    const id = lastSnapshot.holdersPayload.snapshotId;
    downloadBlob(
      `xao-holders-${id}.txt`,
      lastSnapshot.exportTexts?.holdersTxt || lastSnapshot.simpleList,
      'text/plain'
    );
  });

  els.dlNftIdsTxt.addEventListener('click', () => {
    if (!lastSnapshot) return;
    const id = lastSnapshot.holdersPayload.snapshotId;
    downloadBlob(
      `xao-nft-ids-${id}.txt`,
      lastSnapshot.exportTexts?.nftsTxt || lastSnapshot.nftIdListText || '',
      'text/plain'
    );
  });

  els.dlRawJson.addEventListener('click', () => {
    if (!lastSnapshot) return;
    const id = lastSnapshot.holdersPayload.snapshotId;
    const body = lastSnapshot.exportTexts?.nftsJson
      || JSON.stringify(lastSnapshot.rawPayload, null, 2);
    downloadBlob(`xao-raw-${id}.json`, body, 'application/json');
  });

  // ?demo=1 loads sample results without hitting the network
  if (new URLSearchParams(window.location.search).get('demo') === '1') {
    const demoHolders = [
      { address: 'rDemoHolder11111111111111111111111', count: 12, isIssuer: false, nfts: [] },
      { address: 'rDemoHolder22222222222222222222222', count: 7, isIssuer: false, nfts: [] },
      { address: 'rDemoHolder33333333333333333333333', count: 3, isIssuer: false, nfts: [] },
      { address: XAO_MEMBERSHIP.issuer, count: 2, isIssuer: true, nfts: [] }
    ];
    const totalNFTs = demoHolders.reduce((sum, h) => sum + h.count, 0);
    const demoPayload = {
      issuer: XAO_MEMBERSHIP.issuer,
      taxon: XAO_MEMBERSHIP.taxon,
      collectionName: XAO_MEMBERSHIP.label,
      totalNFTs,
      uniqueHolders: demoHolders.length,
      heldByIssuer: 2,
      heldByOthers: totalNFTs - 2,
      externalHolders: 3,
      unresolvedCount: 0,
      holders: demoHolders,
      timestamp: new Date().toISOString(),
      snapshotId: stamp()
    };
    const demoNftIds = [
      '00080000DEMO00000000000000000000000000000000000000000001',
      '00080000DEMO00000000000000000000000000000000000000000002',
      '00080000DEMO00000000000000000000000000000000000000000003'
    ];
    lastSnapshot = {
      holdersPayload: demoPayload,
      rawPayload: {
        issuer: demoPayload.issuer,
        taxon: demoPayload.taxon,
        collectionName: demoPayload.collectionName,
        total: totalNFTs,
        nfts: [],
        timestamp: demoPayload.timestamp
      },
      simpleList:
        demoPayload.holders.map((h) => `${h.address}${h.isIssuer ? ' (ISSUER)' : ''}: ${h.count}`).join('\n') +
        '\n',
      nftIdListText: `${demoNftIds.join('\n')}\n`,
      externalHolders: demoPayload.holders.filter((h) => !h.isIssuer)
    };
    renderSummary(demoPayload);
    renderExportPreviews(lastSnapshot);
    els.results.hidden = false;
  }
})();
