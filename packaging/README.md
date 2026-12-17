# Windows x64 installer

Build from a fresh checkout on Windows x64 with Node.js 24, .NET Framework 4.x and Unicode NSIS. The published 0.2.0 build uses the electron-builder NSIS 3.0.4.1 toolchain. Set MAKENSIS to the full path of makensis.exe if it is not on PATH.

```powershell
npm ci
node node_modules/electron/install.js
npm run typecheck
npm run build
node --test --test-concurrency=3 tests/*.test.mjs
node packaging/windows.mjs
```

The output is in `release/`. Use an empty output directory. Skip `npm run setup` for this distribution. It would install additional provider-specific software into the native directory. The packaging script intentionally rejects that layout. The installer bundles Electron, the offline validation runtime and license notices. Provider tools and credentials are separate.

The installer registers the application for the current user. The Start menu has separate normal and demo shortcuts. A pre-existing desktop shortcut is left intact. Uninstallation removes the known program files and retains user data. Exit via the tray before upgrading or uninstalling.

For a test install use an isolated Windows user and an unused directory. Check both shortcuts, launch `Ritacode.exe --check`, and send two messages in Demo. Verify that uninstall removes the application registration and leaves any user-created files untouched.
