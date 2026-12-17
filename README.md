# Julen 2026

Privat, delt aktivitetskalender (PWA) for 18.–28. desember. Tre faste brukere logger inn med e-postkode og forblir innlogget. Endringer synkroniseres live og varsles som push til de andre.

- **Stack:** Node 22 + Express, PostgreSQL, vanilla JS PWA. Ingen byggesteg.
- **Innlogging:** e-post + 6-sifret kode (Brevo), kun adresser i `ALLOWED_EMAILS`. Sesjon varer ca. 400 dager og fornyes ved bruk.
- **Push:** Web Push (VAPID-nøkler genereres automatisk og lagres i databasen). På iPhone må appen legges til på hjemskjermen først.
- **Startinnhold:** seedes én gang fra `Julen 2026.docx` (se `SEED` i `server.js`).
- **Miljøvariabler:** se `.env.example`. Port 3000.

Lokalt: sett `DATABASE_URL`, `ALLOWED_EMAILS` og `DEV_LOG_CODES=1`, kjør `npm install && npm start`.

Kontakt: Håvard (haavard.kvinnesland@bas.no).
