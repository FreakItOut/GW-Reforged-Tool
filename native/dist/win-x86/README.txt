ReforgedBridge native artifacts (wave N1)

refbridge.dll          x86 injected bridge (loads refbridge_gwca.dll from this directory by full path)
refbridge_gwca.dll     vendored GWCA C-ABI library (MIT, from GWToolboxpp; unique module name so GWToolbox coexistence works)
refbridge-injector.exe x86 injector: refbridge-injector.exe <pid> <dllPath>
refbridge-mock.exe     host mock server for local protocol/E2E testing

Runtime discovery dir: %LOCALAPPDATA%\GW Reforged Tool\bridge (override REFBRIDGE_DIR).
Docs: docs/BRIDGE_SPEC.md, native/README.md
