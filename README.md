# DCDS — Role-Based Spreadsheet Database System

## Folder Contents
- `package.json` — Node.js project manifest & dependencies (`express`, `cors`)
- `server.js` — Backend REST API, RBAC enforcement engine, auto-incrementing `DCDS` ID generator, and JSON file persistence (`database.json`)
- `public/index.html` — Single-page frontend web interface

## Quick Deploy on Oracle Cloud VM
1. Upload & unzip `dcds-app.zip` on your Oracle Cloud instance (`unzip dcds-app.zip && cd dcds-app`).
2. Install Node.js 20+ and PM2 if not installed, then run:
   ```bash
   npm install
   pm2 start server.js --name "dcds-portal"
   pm2 save
   ```
3. Open TCP port `3000` (and/or `80`) in both your Oracle Cloud VCN Security List and Ubuntu `iptables`.
4. Open `http://<YOUR_ORACLE_PUBLIC_IP>:3000` in any browser.
