# VitaTrack

VitaTrack is an offline-capable health, fitness and nutrition diary for iPhone and desktop. It organizes Apple Health exports and nutrition diaries locally. It has no accounts, paid APIs, tracking or application server.

## Run locally

Use Node.js 24 and npm. The production build requires HTTPS when served remotely.

```sh
npm ci
npm run dev
npm run lint
npm run typecheck
npm test
npm run build
npm run test:browser
```

Browser tests use installed Chromium or Playwright Chromium. Install the latter with `npx playwright install chromium`. The workflow also verifies the production application at the repository subpath.

## Use on iPhone

1. Open the HTTPS site in Safari. Choose Share, then Add to Home Screen if you want a standalone app.
2. In Apple Health, tap your profile, choose Export All Health Data and save the ZIP to Files.
3. In VitaTrack, open Import Centre, select the export, review the preview and confirm.
4. Log food directly or export the official diary JSON from ChatGPT and import it through Nutrition. Review changes to a previously completed day.
5. Use Backup Centre to generate and verify a passphrase-encrypted copy. Confirm the external save after locating the file in Files or Downloads. To move devices, open VitaTrack on the new device, verify the backup and restore.

## Documentation

- [Version 1 development specification](VitaTrack-Codex-master-prompt.md)
- [Architecture and data model](docs/ARCHITECTURE.md)
- [Apple Health import](docs/APPLE-HEALTH-IMPORT.md)
- [Data reconciliation](docs/DATA-RECONCILIATION.md)
- [Nutrition schema](docs/NUTRITION-SCHEMA.md) and [ChatGPT diary workflow](docs/CHATGPT-NUTRITION-DIARY.md)
- [Backup and restoration](docs/BACKUP-RESTORE.md)
- [Privacy](docs/PRIVACY.md)
- [Deployment](docs/DEPLOYMENT.md)
- [Testing](docs/TESTING.md)
- [Roadmap and implementation limits](docs/ROADMAP.md)

Keep personal files in your own storage. Source control and automated tests use synthetic records only.
