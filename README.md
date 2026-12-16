# XAO DAO Membership Snapshot

**Live page:** [https://building-it-higher.github.io/xao-membership-snapshot/](https://building-it-higher.github.io/xao-membership-snapshot/)

Browser-only tool that makes **XAO DAO membership NFT holder data** easy to pull from a public Clio node.

Created by **[@Handy_4ndy](https://github.com/Handy_4ndy)** so anyone can grab a live snapshot without a lookup form or backend.

- **Issuer:** `rMFNnkPvDmsBVriFh3QRMMRKaVHsSuChdg`
- **Taxon:** `1`
- Fixed collection — one **Snapshot holders** button
- Downloads stay in the browser (holders JSON/TXT, NFTs JSON/TXT)
- Expandable previews + copy-full if you want to inspect before downloading

Part of the [Building it Higher](https://github.com/building-it-higher) collaboration. Community toolkit, not an official XAO DAO product.

## Local preview

```bash
npx --yes serve . -p 4173
```

- App: http://localhost:4173/
- Offline UI sample: http://localhost:4173/?demo=1

## GitHub Pages

Published from `main` at:

**https://building-it-higher.github.io/xao-membership-snapshot/**

## Clio endpoints

`nfts_by_issuer` is Clio-only. The page tries:

- `wss://s2.ripple.com`
- `wss://s1.ripple.com`
- `wss://honeycluster.io`

Failover walks the list on connect/fetch failure.

## House note

Do not commit live holder lists or member PII into git. Fetches and exports are client-side only.
