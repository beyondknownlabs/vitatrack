# GitHub Pages deployment

Vite builds a relative-base production bundle with a scope-relative manifest and service worker. The same build works at `/vitatrack/` or on a dedicated origin. Build output contains static assets and the public nutrition contract. It has no personal health data.

To publish when authorized, choose GitHub Actions under the repository's Pages settings, then run **Publish VitaTrack to GitHub Pages** from `main`. The manual workflow runs lint, types, core tests, production build and Chromium smoke tests before deploying. Verify the resulting Pages URL over HTTPS, the manifest icon requests and the offline reload after the worker finishes its first install. The deployment workflow uses no application secrets. GitHub Actions hosting and Pages repository settings must be enabled for the workflow to run.

For preview, run `npm run build` followed by `npm run preview -- --host 0.0.0.0 --port 3000`. A preview URL and a final URL can have different origins and storage. Before changing origins, save and verify an encrypted external backup.
