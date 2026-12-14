# turbowarp-sb3-save-format

The vocabulary for saving an SB3 in a chosen format: which form the **extensions**, the **source
data** and the **assets** of one project are stored in.

Japanese: [README.ja.md](README.ja.md)

## Why this is a package of its own

Extensions, source data and assets each already had their own words for where their bytes live, in
three different packages. A save or a conversion that offers a choice per payload needs one set of
names, readable from a CLI, from a save dialog in the GUI and from each per-payload converter, and
depended on by none of them in return.

## The vocabulary

| Payload | What it is |
| --- | --- |
| `extensions` | The custom extensions the project loads |
| `source` | The source data a document owner keeps, such as a DSL script |
| `assets` | The images and sounds the project uses |

| Format | Where the bytes are |
| --- | --- |
| `remote-non-cacheable` | Only an HTTPS reference is stored; the bytes are fetched every time and no copy is kept |
| `remote-cacheable` | Only an HTTPS reference is stored, and a verified copy may be kept in the browser |
| `embedded-file` | A file inside the SB3 ZIP, named by a relative path |
| `embedded-data` | Inside `project.json`, as a `data:` URL — the one form a standard TurboWarp host opens on its own |

A payload left unset in a selection is kept exactly as the project already stores it.
`assetsAsProjectAssets` additionally stores each asset as a costume, a backdrop or a sound.

These are the Loader's four Manifest source types, spelled identically, so a choice made in a save
screen reaches the Manifest without being translated.

This refines **where** the bytes are, not how a payload is represented. A document source kind of
[`@kubohiroya/turbowarp-document-source`](https://github.com/kubohiroya/turbowarp-document-source)
also spells one of its values `embedded-file`, but that is a reference kind whose representation
(text, YAML blocks, schema blocks) is independent. The two are separate types, and neither is an
alias of the other.

## Capabilities belong to the implementation, not here

What can actually be written differs per implementation: a CLI that rewrites a built SB3, a save
dialog in the GUI and a per-payload converter do not support the same pairs. So this package does
not decide that. Each caller passes its own `Sb3SaveCapabilities`, and a refusal has to say what is
missing. One shared table would make a save dialog refuse a format with a command-line flag as the
reason.

```ts
import {
  normalizeSb3SaveSelection,
  sb3SaveCapabilities,
  describeSb3SaveFormats,
} from '@kubohiroya/turbowarp-sb3-save-format';

// A converter that rewrites extensions only.
const capabilities = sb3SaveCapabilities({
  formats: {
    'source:remote-non-cacheable': 'A remote source document is owned by turbowarp-document-source.',
    // ...one entry per pair this implementation cannot write
  },
  projectAssets: 'Use the asset conversion command instead of this one.',
});

describeSb3SaveFormats(capabilities);
// 'extensions: remote-non-cacheable|remote-cacheable|embedded-file|embedded-data; source: ...'

normalizeSb3SaveSelection({extensions: 'remote-cacheable'}, capabilities);
// {extensions: 'remote-cacheable', source: undefined, assets: undefined, assetsAsProjectAssets: false}

normalizeSb3SaveSelection({source: 'remote-non-cacheable'}, capabilities);
// TypeError: Cannot save source as remote-non-cacheable: A remote source document is owned by ...
```

A named payload is never silently downgraded or ignored: a choice the capabilities cannot honour is
refused, naming the payload, the format and what is missing.

## The dialog

`./dialog-model` turns capabilities and a draft into the rows a dialog draws, with no DOM and no
dependencies. Every rule about what can be chosen lives there, so it is tested once and a CLI can
print the same rows.

```ts
import {sb3SaveDialogModel, chooseSb3SaveFormat} from '@kubohiroya/turbowarp-sb3-save-format/dialog-model';

const model = sb3SaveDialogModel(capabilities, chooseSb3SaveFormat({}, 'extensions', 'remote-cacheable'));
model.rows;          // one per payload; each option carries enabled + the reason when disabled
model.selection;     // only honourable choices — pass it straight to a save
model.refusals;      // a draft choice this build cannot write, and what is missing
model.unchanged;     // true when the selection would change nothing
```

A form the host cannot write is shown disabled with its reason rather than hidden: someone who
came looking for it should learn what is missing. A draft that names such a form is not an error —
a project saved by another build can carry one — so that payload is kept as built and the reason
is reported.

`./react` draws the model, and `./styles.css` carries its own scoped styles. React is an optional
peer, so a Node CLI importing the root export has no React in its tree.

```tsx
import {Sb3SaveFormatDialog} from '@kubohiroya/turbowarp-sb3-save-format/react';
import '@kubohiroya/turbowarp-sb3-save-format/styles.css';

<Sb3SaveFormatDialog
  capabilities={capabilities}
  language="ja"
  onSave={(selection) => save(selection)}
  onCancel={close}
/>;
```

The component is emitted with the classic JSX runtime, which React 16 hosts need. Pass `draft` and
`onDraftChange` to control it; leave them out and it keeps its own draft.

## Changing the form of chosen extensions (browser and Node)

`./extension-format` holds the one implementation of the conversion. It hashes with
`crypto.subtle`, encodes base64 without `Buffer` and reaches the network only through the `fetch`
it is given, so the same code runs in a browser and in Node. `./writer` below is the Node
convenience over it.

```ts
import {sb3SaveCapabilities} from '@kubohiroya/turbowarp-sb3-save-format';
import {
  convertSb3ExtensionFormats,
  readSb3Extensions,
} from '@kubohiroya/turbowarp-sb3-save-format/extension-format';

const extensions = await readSb3Extensions(archive, project); // id, form, sha256, url when known
const result = await convertSb3ExtensionFormats(
  archive,
  project,
  {'my.extension.id': {format: 'remote-cacheable', url: 'https://example.test/ext@1.2.0/ext.js'}},
  {capabilities: sb3SaveCapabilities(), signal},
);
// result.archive and result.project are new; archive and project are untouched.
```

- Only the extensions named in the change map are converted. Every other extension, archive entry
  and project field — including the Manifest's `uri` — is kept as it was.
- A form change keeps the code: the same bytes and the same SHA-256, the execution mode,
  dependencies and version. Both carried forms keep the address the bytes came from, so a later
  conversion can go back to the same reference without a fetch.
- A legacy `data:` extension recorded only in `extensionURLs` is read too. Its origin is unknown,
  so turning it into a reference needs the URL from the caller; nothing is guessed from its ID.
- Going from a reference to a carried form fetches the pinned bytes with `redirect: 'error'`,
  `credentials: 'omit'` and `cache: 'no-store'`, and refuses any other bytes. There is no cache
  port: embedding a `remote-non-cacheable` extension never reads or writes a stored copy.
- All the conversions in one call succeed together or the call throws `Sb3ExtensionFormatError`
  and nothing is returned. Choosing or resolving a version is not this module's job.

## Writing a chosen form (Node)

`./writer` writes a form into an SB3 that is already unpacked: it takes the archive entries and the
parsed project, so packing stays with the caller. It converts every extension to one form, in
place, by calling `convertSb3ExtensionFormats`. It is a separate entry point because its
synchronous reader hashes with `node:crypto`; the root export stays dependency-free.

```ts
import {sb3SaveCapabilities} from '@kubohiroya/turbowarp-sb3-save-format';
import {writeSb3ExtensionFormat} from '@kubohiroya/turbowarp-sb3-save-format/writer';

await writeSb3ExtensionFormat(archive, project, 'embedded-file', {
  capabilities: sb3SaveCapabilities(),  // required: what this build can write
  unsandboxed: ['my.extension.id'],     // the only IDs that may ask for an unsandboxed host
  urls: {'my.extension.id': 'https://example.test/ext.js'}
});
```

A browser uses `./extension-format` instead. Converting a form whose bytes may come from the
cached copy is the loader's `prepareExtensionAddition`, which has a cache port. This writer has none, so its only byte
source is the network: it can write **which form a work records**, never the copy a viewer's
browser holds.

More writer options:

- `version` is recorded in the Manifest for provenance only; it never grants execution permission.
- `keepEmbeddedData: true` also keeps the `data:` carrier beside a form that is not already `embedded-data`, so one SB3 loads in both a standard TurboWarp host and a Plus host (a Plus host prefers the Manifest's own copy).
- `remoteCompatibilityCarriers: ['extension.id']` stores, besides the remote Plus Manifest entry, a small `data:` script for a standard TurboWarp host. It targets unsandboxed extensions that register synchronously at evaluation time. When a viewer lets a standard host run the extension and fetch from the network, the carrier fetches the body from the pinned HTTPS URL, checks its SHA-256 and registers it; if fetching or checking fails, the project stops and the stage shows the extension ID, the version (if recorded), the URL and the reason. It needs a remote format and cannot be combined with `keepEmbeddedData`. `supportsRemoteCompatibilityCarriers` (always `true`) lets a caller detect that the writer knows this option. In `convertSb3ExtensionFormats` the same switch is `remoteCompatibilityCarrier: true` on a change entry.
- `fetch` and `timeoutMs` replace the global `fetch` and the fetch timeout.

Two more helpers are exported from `./writer`:

- `readSb3ExtensionPayloads(archive, project)` lists every extension the project carries, whichever form holds it (the Node counterpart of `readSb3Extensions`). A Plus Manifest wins over a `data:` carrier for the same ID, and a `data:` URL counts only when its ID is declared in `extensions`.
- `verifySb3ExtensionUrls(project, {fetch, timeoutMs})` fetches every URL the Manifest names (redirects are refused) and throws unless each one serves exactly the bytes its SHA-256 pins, because such an SB3 would be rejected by a Plus host with `DIGEST_MISMATCH`. It returns the verified extension IDs.

## API

- `Sb3SavePayload`, `Sb3SaveFormat`, `sb3SavePayloads`, `sb3SaveFormats`, `sb3SaveFormatKey`
- `Sb3SaveSelection`, `Sb3SaveFormatSupport`, `Sb3SaveFormatKey`
- `Sb3SaveCapabilities`, `Sb3SaveRefusals`, `sb3SaveCapabilities`
- `sb3SaveFormatSupport`, `sb3SupportedSaveFormats`, `normalizeSb3SaveSelection`,
  `describeSb3SaveFormats`

No dependencies and no runtime of its own.

## Publishing assets and the VM host

The following entry points serve a host such as an editor. They do not import a GUI module; the host passes in the values, data and callbacks they need.

- `./project-payloads` — `createProjectPayloadCodec(archiveOptions)` returns the codec (`inventory`, `configurePayloads`, `decodePayloads`, `encodePayloads`, `digest`, `bundleMaterials`) that reads and writes where a project's source documents and assets are stored.
- `./project-payload-host` — `createProjectPayloadService(codec)` returns `createProjectPayloadHost(vm, options)` and `saveProjectForPackager(vm)`. The host created for a VM offers `read`, `loaded`, `publication()`, `cacheEmbedding()`, `releaseAfterSave()` and `convert()`.
- `./native-assets` — `createNativeAssetConversion(codec)` returns `nativeAssetConversion(vm, vmModules, guard)`, which adds a bundled image or sound to a sprite or the stage as a costume, backdrop or sound.
- `./payload-publication` — described next.

`preparePayloadPublication(codec, inventory, ids, signal?)` in `./payload-publication` copies the bytes of the selected images, sounds and supported documents and returns publishing files named by SHA-256. Each read of `files` returns a fresh copy, so a publishing adapter cannot change the verification source. It does not depend on GitHub or on authentication.

After publishing, `plan.verify(siteURL, format, {fetch, signal})` checks that each `remote-cacheable` or `remote-non-cacheable` URL matches the original data. `verifiedEntries()` is available only after every item has passed. The same plan and byte check work in Node, but a successful fetch from Node does not prove that the browser's CORS succeeds; an editor verifies with an anonymous GET from a real browser.

The VM host provides `publication().prepare(ids, signal?)`. `assertCurrent()`, `verify()` and `apply()` of the returned plan check for project switches, edits, cancellation and host disposal, and an explicit apply changes only the selected items. Settings and caches of unselected items are kept, and persistence happens through the normal SB3 save. A failed publication or verification never removes an embedded copy.

`cacheEmbedding().apply()` of the payload host returns optional `diagnostics` with `sha256`, `reason` (`missing`, `corrupt`, `unavailable`) and the fallback `source` (`project`, `none`). A copy inside the project is used only after its SHA-256 matches, and raw storage errors are not exposed. `readWithStatus` of the Loader is used when available to tell compressed-data corruption from storage failure. No cache claim is released before a successful save.

## Division of responsibility with the Editor's implementation

Where the Editor's own implementation was migrated from, and the license check, are recorded in [EDITOR-MIGRATION.md](EDITOR-MIGRATION.md).
The public APIs added here do not import a GUI module; they receive the values, data and callbacks they need from the host.

## Development

```bash
pnpm install
pnpm run check   # typecheck, tests, build, pack --dry-run
```

## License

[MPL-2.0](LICENSE). The vocabulary was extracted from `src/builder/sb3-save-format.ts` of
[turbowarp-kamishibai-app](https://github.com/kubohiroya/turbowarp-kamishibai-app), which is under
the same license and by the same author.

The project payload host returns optional `diagnostics` from `cacheEmbedding().apply()`: each records `sha256`, `reason` (`missing`, `corrupt`, `unavailable`) and `source` (`project`, `none`). A project fallback is used only after SHA-256 verification; storage error details are not exposed. `readWithStatus` is used when available to distinguish compressed corruption from storage failures. No cache claim is released before a successful save.
