# DTU Update Portal

A Node.js-based portal for DTU firmware and certificate updates. The project follows the architecture described in the DTU Update Portal Architecture and Workflow document.

## Stack

- Frontend: React + Vite
- Backend: Node.js + Express
- Database: MySQL
- Security: OpenSSL signing workflow, API auth, role checks
- Browser serial control: Web Serial API

## Project structure

- `client/` – browser UI for DTU connections and update workflow
- `server/` – REST API and DTU update orchestration

## Quick start

1. Copy `server/.env.example` to `server/.env`
2. Update database and environment details
3. Install dependencies:
   ```bash
   npm install
   ```
4. Start the full application:
   ```bash
   npm run dev
   ```
5. Open the frontend in the browser.

## Production build

```bash
npm run build
npm run start
```

## Notes

This starter project implements the architecture and workflow skeleton, including secure API design, device workflow state, job records, and a serial/control flow. The actual DTU vendor command timing and certificate policy must be validated on real hardware before production deployment.

## Send installation reports to Google Sheet

The **Send to Google Sheet** button in the Installation report writes the report as one row in a
Google Sheet (one row per DTU, matched by IMEI; re-sending updates that row).

1. Open your Google Sheet > **Extensions > Apps Script**, paste [google-sheet/AppsScript.gs](google-sheet/AppsScript.gs), save.
2. **Deploy > New deployment > Web app**, Execute as **Me**, Who has access **Anyone**. Copy the URL ending in `/exec`.
3. Paste the URL into `GOOGLE_SHEET_URL` in [client/src/config/googleSheet.config.js](client/src/config/googleSheet.config.js)
   and rebuild the APK (`npm run android:apk` in `client/`). Technicians don't see or change it.

Reports that can't be sent (no internet) are kept on the phone and go out with the next send.
Rows are written to the sheet tab **Installations** (created if missing); columns are set in
`buildSheetRow` in `client/src/report/googleSheet.js`.
