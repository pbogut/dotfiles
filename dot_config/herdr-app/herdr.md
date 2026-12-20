# Herdr App development

Store state that needs to follow a space across devices in an `hc` document
on the core that owns the space. Use `doc.get` and versioned `doc.set` with
`on` for remote machines. Store the core's own IDs without the viewer's
machine prefix. On a version conflict, read again and merge the intended change.

The `pbogut-projects` document holds project markers, naming state, activity,
Keep awake, suspended tabs, snoozes and manual folder assignments. See
`mods/pbogut-tabs/documents.js` and `mods/pbogut-tabs/project-state.js`.
Use `hc events` to pick up changes made by other clients.

Herdr App's `shared()` shares values between mods on one client. Use it and
`localStorage` for local preferences or cached views. Keep window focus, picker
history and sidebar presentation local.

See [README.md](README.md#checks) for test commands. Exercise shared state
with `python3 -B assets/tests/herdr_app/documents_remote.py` from the repo
root. It uses two disposable cores and separate app windows.
