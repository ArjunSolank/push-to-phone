# Cookie Inspector & Editor + OpenWA WhatsApp Gateway

A cross-browser (Chrome, Edge, Brave, and Firefox) Manifest V3 extension to view, search, edit, import, and export all browser cookies, connect your phone to WhatsApp via QR code (OpenWA-compatible local gateway), and send text messages or **all cookies** directly to WhatsApp.

## Features

### 1. Cookie Inspector & Editor
- **Current Tab & All Browser Cookies**: Toggle between cookies for the active tab and every cookie stored across all domains and cookie stores (Default, Private/Incognito, Firefox Containers, and CHIPS partitioned cookies where supported).
- **Full-Page Manager (`Full View ↗`)**: Opens a full-tab workspace with a searchable domain sidebar, sorting, multi-filter toolbar, and bulk operations.
- **Edit Every Field**: Edit `name`, `value` (with live URL-decoded & JSON preview), `domain`, `path`, `expirationDate`/presets, `SameSite`, `Host-only`, `Secure`, `HttpOnly`, `Session`, and `storeId`.
- **Import / Export / Bulk Delete**: Import and export JSON cookie arrays, duplicate cookies, or bulk-delete visible cookies.

### 2. Built-in OpenWA-Style Local WhatsApp Server + Extension UI
- **Connect Phone via QR Code**: Create/start WhatsApp sessions and scan the live QR code right inside the extension's **WhatsApp** tab (`Settings -> Linked Devices -> Link a Device`).
- **Send Any Text Message**: Send custom WhatsApp messages (or insert the active page title + URL) to any phone number or group (`@g.us`).
- **Show / Send All Cookies in WhatsApp**:
  - Click **Send to WA** in the cookie toolbar to send all currently visible/filtered cookies straight to WhatsApp.
  - Or open the **WhatsApp** tab and click **Send Tab Cookies** or **Show All Cookies in WhatsApp** (supports both readable text and JSON, automatically split across messages if large).
  - Click **WA** on any individual cookie card to pre-fill that cookie in the WhatsApp composer.
- **Compatible with `rmyndharis/OpenWA`**: Implements `/api/health`, `/api/sessions`, `/api/sessions/:id/start`, `/api/sessions/:id/qr`, and `/api/sessions/:id/messages/send-text`, so you can also point the Gateway URL at an external `rmyndharis/OpenWA` instance with an `X-API-Key`.

---

## Setup & Usage

### Step 1: Start the Local WhatsApp Gateway
```bash
cd cookie-editor-extension/server
npm install
npm start
```
The server starts on `http://127.0.0.1:3000` (optional env vars: `PORT`, `HOST`, `OPENWA_API_KEY`).

### Step 2: Load the Browser Extension

#### Chrome, Edge, or Brave
1. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the `cookie-editor-extension` folder.
4. (Optional) Enable **Allow in Incognito** in the extension's **Details** page if you want to inspect Incognito cookies.

#### Firefox
1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...** and select `cookie-editor-extension/manifest.json`.
3. Grant all-sites access in `about:addons` if prompted.

### Step 3: Link Your Phone & Send Cookies
1. Open the extension popup (or **Full View ↗**) and switch to the **WhatsApp** tab.
2. Click **Connect / Show QR** and scan the QR code with WhatsApp on your phone (**Settings → Linked Devices → Link a Device**).
3. Enter your phone number with country code (e.g. `919876543210`, without `+`).
4. Type a message and click **Send Text**, or click **Show All Cookies in WhatsApp**!

---

## Running Unit Tests

```bash
cd cookie-editor-extension
node --test tests/*.test.mjs
```
