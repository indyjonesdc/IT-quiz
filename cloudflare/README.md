# Backend IndyGames na Cloudflare

- Worker `indygames-api` (`worker.js`), D1 databáze `indygames` (`schema.sql`), živé místnosti přes Durable Object `Room`.
- Prohlížeč s ním mluví jen přes `assets/indy-backend.js`.
- Hesla: PBKDF2-SHA256. Starší účty bez hesla v D1 se při prvním přihlášení jednou ověří proti původní databázi v Supabase a heslo se uloží sem.
- Google: ověřuje se podepsaný ID token, žádný client secret není potřeba. Povolená adresa webu je u klienta `indygames` v Google Cloud Console.
- `tests/backend.integration.mjs` se pouští jen proti lokální kopii (`wrangler dev`), nikdy proti ostré databázi.
