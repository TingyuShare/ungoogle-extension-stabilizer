# 🧩 Ungoogle Extension Stabilizer

**Keep your Chromium extensions exactly where you want them — no more, no less.**

A Chrome Manifest V3 extension that automatically maintains extension consistency across Chromium-based browsers. Define your desired extension list once, and the stabilizer handles the rest: installing missing extensions, removing unwanted ones, and ensuring nothing drifts over time.

---

## ✨ Features

- **Declarative Management** — Paste extension IDs (one per line), save, done.
- **Auto-Install** — Missing extensions are automatically installed via CRX direct download URLs. No clicking through the Web Store.
- **Auto-Remove** — Extensions not in your list are automatically uninstalled on the next sync.
- **Scheduled Sync** — Configurable periodic checks (default: every 30 minutes) keep things consistent.
- **Self-Healing** — If a managed extension is accidentally removed, the stabilizer detects it and re-installs automatically.
- **Zero-Touch Popup** — One-click "Sync Now" from the popup runs a full consistency pass.
- **Lightweight** — Manifest V3 service worker. No persistent background page. Minimal resource usage.

---

## 🚀 Installation

### From Source (Developer Mode)

1. Clone or download this repository.
2. Open your Chromium browser and navigate to `chrome://extensions/`.
3. Enable **Developer mode** (toggle in the top-right corner).
4. Click **Load unpacked** and select the project folder.
5. The 🧩 icon appears in your toolbar — you're ready to go.

### From Chrome Web Store

> Coming soon.

---

## 📖 Usage

### 1. Define Your Extensions

Click the 🧩 toolbar icon to open the popup. Paste your extension IDs, one per line:

```
gcbommkclmclpchllfjekcdonpmejbdp
cjpalhdlnbpafiamejdnhcphjbkeiagm
nngceckbapebfimnlniiiahkandclblb
```

> **How to find an extension ID:** Visit the extension's page on the [Chrome Web Store](https://chromewebstore.google.com). The ID is the long string in the URL:
> `https://chromewebstore.google.com/detail/`**`abcdefghijklmnop`**

### 2. Save & Sync

Click **Save** — the stabilizer stores your list and triggers an immediate sync:

- ✅ Missing extensions are installed automatically.
- 🗑 Extra extensions are removed (with a confirmation prompt per extension).

### 3. Relax

The stabilizer runs a sync check on schedule (default: every 30 minutes). If anything changes — an extension is removed, a new one appears — the stabilizer corrects it.

---

## ⚙️ Settings

Click ⚙️ in the popup header to configure:

| Setting | Default | Description |
|---------|---------|-------------|
| Sync interval | 30 min | How often to run automatic consistency checks |
| Auto-install | On | Automatically install missing extensions |
| Auto-remove | On | Automatically remove extra extensions |
| Notifications | On | Show desktop notifications for sync events |

---

## 🏗 How It Works

### Architecture

```
┌─────────────────────────────────────────┐
│              Popup (UI)                  │
│  - Input extension IDs                  │
│  - Trigger manual sync                  │
│  - View status / logs                   │
│  - Execute removals (user gesture)      │
└──────────────┬──────────────────────────┘
               │ chrome.runtime.sendMessage
┌──────────────▼──────────────────────────┐
│       Service Worker (Background)        │
│  - Store desired extension list         │
│  - Install missing via CRX URLs         │
│  - Collect extras for removal           │
│  - Schedule periodic sync alarms        │
│  - Monitor install/uninstall events     │
└──────────────┬──────────────────────────┘
               │
┌──────────────▼──────────────────────────┐
│         Chrome Extension APIs            │
│  - chrome.management                    │
│  - chrome.storage                       │
│  - chrome.alarms                        │
│  - chrome.tabs                          │
│  - chrome.notifications                 │
└─────────────────────────────────────────┘
```

### Install Method

Extensions are installed via **CRX direct download URLs** from the Chrome Web Store:

```
https://clients2.google.com/service/update2/crx
  ?response=redirect
  &prodversion=130.0.0.0
  &acceptformat=crx2,crx3
  &x=id%3D{EXTENSION_ID}%26uc
```

Navigating to this URL triggers Chrome's native extension install flow — no DOM parsing or button clicking required.

### Removal & User Gestures

Chrome requires a **user gesture** for `chrome.management.uninstall()`. The stabilizer handles this by executing removals from the popup context (where the user's click on "Sync Now" provides the gesture), with per-extension confirmation dialogs.

---

## 📁 Project Structure

```
ungoogle-extension-stabilizer/
├── manifest.json          # Manifest V3 configuration
├── icons/                 # Extension icons (16, 48, 128)
├── src/
│   ├── background.js      # Service worker — core logic
│   ├── popup.html         # Popup UI
│   ├── popup.css          # Popup styles
│   └── popup.js           # Popup logic
├── scripts/
│   └── generate-icons.js  # Icon generation script
├── .gitignore
└── README.md
```

---

## 🔒 Permissions

| Permission | Why |
|------------|-----|
| `management` | List, install, and uninstall extensions |
| `storage` | Persist your extension list and settings |
| `alarms` | Schedule periodic consistency checks |
| `tabs` | Open CRX install URLs in background tabs |
| `notifications` | Alert you about sync events |

**No data leaves your browser.** Everything is stored locally via `chrome.storage.local`.

---

## 🤝 Contributing

Contributions are welcome and appreciated! Here's how you can help:

### Ideas & Feedback

- **Feature requests** — Open an issue with the `enhancement` label.
- **Bug reports** — Include your browser version, steps to reproduce, and console logs.

### Code Contributions

1. Fork the repository.
2. Create a feature branch: `git checkout -b feature/amazing-idea`
3. Make your changes.
4. Test thoroughly by loading the extension unpacked in `chrome://extensions/`.
5. Submit a pull request with a clear description.

### What We'd Love Help With

| Area | Ideas |
|------|-------|
| 🌐 **i18n** | Translations for the popup UI |
| 🎨 **UX** | Better status indicators, dark/light themes |
| 🧪 **Testing** | Automated tests for sync logic |
| 🔧 **Edge Cases** | Enterprise policy handling, multi-profile support |
| 📦 **Packaging** | CI/CD for release builds, Web Store publishing |
| 🦊 **Firefox** | Port to Firefox's `browser.management` API |

### Code Style

- Use modern JavaScript (ES2020+).
- Keep the service worker stateless where possible.
- Comment non-obvious logic — especially around Chrome API quirks.

---

## 📜 License

MIT © [TingyuShare](https://github.com/TingyuShare)

---

## ⚠️ Limitations

- **Install confirmation:** Chrome's native install prompt still requires a user click for security reasons. The stabilizer navigates to the install URL automatically, but you must confirm.
- **Enterprise-managed extensions:** Extensions installed via GPO/enterprise policy (`mayDisable: false`) cannot be removed by this or any extension.
- **Web Store dependency:** Installation relies on `clients2.google.com` being reachable. Offline or firewalled environments won't work for installs (removal still works).

---

<p align="center">
  <b>Built with ❤️ for the ungoogled Chromium community</b><br>
  <sub>If this project helps you, consider giving it a ⭐</sub>
</p>
