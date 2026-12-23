# Backend IndyGames na Cloudflare

- Worker `indygames-api` (`worker.js`), D1 databáze `indygames` (`schema.sql`), živé místnosti přes Durable Object `Room`.
- Prohlížeč s ním mluví jen přes `assets/indy-backend.js`.
- Hesla: PBKDF2-SHA256. Převzaté účty mají původní bcrypt hash, který se při prvním přihlášení přepíše na PBKDF2.
- Google: ověřuje se podepsaný ID token, žádný client secret není potřeba. Povolená adresa webu je u klienta `indygames` v Google Cloud Console.
- `tests/backend.integration.mjs` se pouští jen proti lokální kopii (`wrangler dev`), nikdy proti ostré databázi.
- Vazby Workeru: `DB` (D1), `ROOM` (Durable Object), `RL_API` (300 požadavků/min na IP) a `RL_ROOM` (60 připojení/min na IP).
- Nová hra, která ukládá skóre, se musí přidat do `CAPS` ve `worker.js`, jinak server výsledek odmítne.
- Skóre se počítá v prohlížeči. Server odmítne nesmysly, ale není to ochrana proti šikovnému podvodníkovi.
