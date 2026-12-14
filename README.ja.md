# turbowarp-sb3-save-format

SB3を「形式を指定して保存」するための語彙です。1つの作品の**機能拡張**・**ソースデータ**・**アセット**を、それぞれどの形で格納するかを言います。

English: [README.md](README.md)

## 独立したパッケージにする理由

機能拡張・ソースデータ・アセットは、バイト列がどこにあるかを言う言葉をそれぞれ別のパッケージに持っていました。payloadごとに形式を選べる保存や変換には、CLIからも、GUIの保存ダイアログからも、payloadごとの変換器からも読めて、どれにも依存し返さない1組の名前が必要です。

## 語彙

| payload | 内容 |
| --- | --- |
| `extensions` | 作品が読み込むカスタム機能拡張 |
| `source` | 文書の所有者が保持するソースデータ（DSL台本など） |
| `assets` | 作品が使う画像と音 |

| 形式 | バイト列の所在 |
| --- | --- |
| `remote-non-cacheable` | HTTPS参照だけを格納し、バイト列は毎回取得する。控えも残さない |
| `remote-cacheable` | HTTPS参照だけを格納し、検証済みの控えをブラウザに保持してよい |
| `embedded-file` | SB3 ZIP内のファイル。相対パスで指す |
| `embedded-data` | `project.json` の中の `data:` URL。標準のTurboWarpホストが自力で開ける唯一の形 |

選択で指定しなかったpayloadは、作品が既に格納している形のまま保持します。`assetsAsProjectAssets` は、各アセットをコスチューム・背景・音としても格納します。

この4つは Loader の Manifest の source type と同じ綴りです。保存画面での選択が翻訳されずに Manifest へ届くようにするためです。

これはバイト列が**どこにあるか**を細かくするもので、payloadの表現方法ではありません。[`@kubohiroya/turbowarp-document-source`](https://github.com/kubohiroya/turbowarp-document-source) の文書ソース種別にも `embedded-file` という値がありますが、あちらは参照の種別で、表現（テキスト・YAMLブロック・スキーマブロック）は独立しています。両者は別の型のままにし、片方をもう片方のaliasにしません。

## 対応可否は実装側が持つ

実際に書ける組み合わせは実装ごとに違います。ビルド済みSB3を書き換えるCLI、GUIの保存ダイアログ、payloadごとの変換器は同じ組み合わせに対応していません。そのため本パッケージは対応可否を決めません。呼び出し側がそれぞれ自分の `Sb3SaveCapabilities` を渡し、拒否には何が足りないかを必ず書きます。1つの表を共有すると、保存ダイアログがコマンドラインのフラグを理由に拒否することになります。

```ts
import {
  normalizeSb3SaveSelection,
  sb3SaveCapabilities,
  describeSb3SaveFormats,
} from '@kubohiroya/turbowarp-sb3-save-format';

// 機能拡張だけを書き換える変換器の場合
const capabilities = sb3SaveCapabilities({
  formats: {
    'source:remote-non-cacheable': 'remoteのソース文書は turbowarp-document-source が所有します。',
    // ...この実装が書けない組み合わせを1件ずつ
  },
  projectAssets: 'このコマンドではなくアセット変換コマンドを使ってください。',
});

describeSb3SaveFormats(capabilities);
// 'extensions: remote-non-cacheable|remote-cacheable|embedded-file|embedded-data; source: ...'

normalizeSb3SaveSelection({extensions: 'remote-cacheable'}, capabilities);
// {extensions: 'remote-cacheable', source: undefined, assets: undefined, assetsAsProjectAssets: false}

normalizeSb3SaveSelection({source: 'remote-non-cacheable'}, capabilities);
// TypeError: Cannot save source as remote-non-cacheable: remoteのソース文書は ...
```

指定したpayloadを黙って格下げしたり無視したりはしません。対応できない選択は、payload・形式・足りないものを挙げて拒否します。

## ダイアログ

`./dialog-model` は capabilities と下書きから、ダイアログが描く行を作ります。DOMにも依存せず、依存パッケージもありません。何を選べるかの規則はすべてここにあるので、一度テストすれば済み、CLIから同じ行を印字することもできます。

```ts
import {sb3SaveDialogModel, chooseSb3SaveFormat} from '@kubohiroya/turbowarp-sb3-save-format/dialog-model';

const model = sb3SaveDialogModel(capabilities, chooseSb3SaveFormat({}, 'extensions', 'remote-cacheable'));
model.rows;          // payloadごとに1行。各選択肢は enabled と、無効なときの理由を持つ
model.selection;     // 書ける選択だけ。そのまま保存へ渡せる
model.refusals;      // このビルドが書けない下書きの選択と、足りないもの
model.unchanged;     // 何も変わらない選択なら true
```

書けない形式は隠さず、理由を添えて無効表示にします。それを探して来た人には、何が足りないのかが分かる必要があります。書けない形式を持つ下書きはエラーではありません（別のビルドで保存された作品が持ち得ます）。そのpayloadはそのまま保持し、理由を報告します。

`./react` がその行を描き、`./styles.css` が自分の範囲に限ったスタイルを持ちます。React は任意のpeerなので、root の export を使うNodeのCLIにReactは入りません。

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

コンポーネントは古典的なJSXランタイムで出力しています。React 16 のホストがこれを必要とするためです。`draft` と `onDraftChange` を渡すと制御でき、渡さなければ自分で下書きを保持します。

## 選んだ拡張の形式を変える（ブラウザーとNode）

`./extension-format` が形式変換の唯一の実装です。`crypto.subtle` でハッシュを取り、`Buffer` を使わずに base64 を扱い、ネットワークには渡された `fetch` だけで接続するため、同じコードがブラウザーでも Node でも動きます。下の `./writer` はこれを使う Node 向けの入口です。

```ts
import {sb3SaveCapabilities} from '@kubohiroya/turbowarp-sb3-save-format';
import {
  convertSb3ExtensionFormats,
  readSb3Extensions,
} from '@kubohiroya/turbowarp-sb3-save-format/extension-format';

const extensions = await readSb3Extensions(archive, project); // ID、形式、SHA-256、判明していれば URL
const result = await convertSb3ExtensionFormats(
  archive,
  project,
  {'my.extension.id': {format: 'remote-cacheable', url: 'https://example.test/ext@1.2.0/ext.js'}},
  {capabilities: sb3SaveCapabilities(), signal},
);
// result.archive と result.project は新しい値。archive と project は変更されない。
```

- 変更表に挙げた拡張だけを変換します。他の拡張、アーカイブのエントリ、作品のフィールド（Manifest の `uri` を含む）はそのまま残します。
- 形式の変更ではコードを変えません。バイト列と SHA-256、実行モード、依存関係、版を維持します。埋め込みの2形式は取得元の URL を保持するので、後で取得し直さずに同じリモート参照へ戻せます。
- `extensionURLs` にしか記録されていない旧来の `data:` 拡張も読みます。取得元は不明なので、リモート参照にするには呼び出し側が URL を渡します。ID から推測しません。
- リモート参照から埋め込みへの変換は、固定されたバイト列を `redirect: 'error'`、`credentials: 'omit'`、`cache: 'no-store'` で取得し、違うバイト列を拒否します。cache port を持たないので、`remote-non-cacheable` を埋め込むときに保存された控えを読み書きしません。
- 1回の呼び出しの変換はすべて成功するか、`Sb3ExtensionFormatError` を投げて何も返さないかのどちらかです。版の選択・解決はこのモジュールの担当ではありません。

## 形式を書く（Node）

`./writer` は、展開済みのSB3に形式を書きます。アーカイブのエントリと解析済みの作品を受け取るので、ZIPへの詰め直しは呼び出し側の仕事です。すべての拡張を1つの形式へその場で書き換え、変換そのものは `convertSb3ExtensionFormats` を呼びます。同期の読み取りで `node:crypto` を使うため別の入口にしてあり、root の export は依存ゼロのままです。

```ts
import {sb3SaveCapabilities} from '@kubohiroya/turbowarp-sb3-save-format';
import {writeSb3ExtensionFormat} from '@kubohiroya/turbowarp-sb3-save-format/writer';

await writeSb3ExtensionFormat(archive, project, 'embedded-file', {
  capabilities: sb3SaveCapabilities(),  // 必須: このビルドが書ける範囲
  unsandboxed: ['my.extension.id'],     // unsandboxed を要求してよい唯一のID
  urls: {'my.extension.id': 'https://example.test/ext.js'}
});
```

`remoteCompatibilityCarriers: ['拡張ID']` を指定すると、リモート形式の Plus Manifest に加え、標準 TurboWarp 用の小さな `data:` スクリプトを格納します。対象はサンドボックス外で動く、評価時に同期的に登録する拡張です。標準ホストで閲覧者が拡張の実行とネットワーク取得を許可すると、キャリアは固定した HTTPS URL から本体を取得し、SHA-256 を照合して登録します。取得や照合に失敗すると作品を停止し、拡張 ID、版（記録されている場合）、URL と理由をステージに表示します。指定を省略するとこのキャリアは追加されません。`keepEmbeddedData` との併用はできません。

ブラウザーは `./extension-format` を使います。控えがバイト列の出所になり得る変換はローダーの `prepareExtensionAddition` の担当で、あちらは cache port を持ちます。この writer は持たないので出所はネットワークだけです。つまり**作品がどの形式を記録するか**は書けますが、見る人のブラウザにある控えには関与できません。

そのほかの writer オプション:

- `version` は Manifest に由来情報としてだけ記録します。実行許可にはなりません。
- `keepEmbeddedData: true` は、`embedded-data` でない形式の隣にも `data:` のキャリアを残します。1つの SB3 が標準 TurboWarp ホストでも Plus ホストでも読み込め、Plus ホストは Manifest 自身の控えを優先します。
- `supportsRemoteCompatibilityCarriers`（常に `true`）で、writer が `remoteCompatibilityCarriers` を知っているかを呼び出し側が検出できます。`convertSb3ExtensionFormats` では変更エントリの `remoteCompatibilityCarrier: true` が同じ指定です。
- `fetch` と `timeoutMs` は、グローバルの `fetch` と取得のタイムアウトを差し替えます。

`./writer` はさらに次を export します。

- `readSb3ExtensionPayloads(archive, project)` は、作品が持つすべての拡張を形式を問わず一覧します（`readSb3Extensions` の Node 版）。同じ ID では Plus Manifest が `data:` キャリアより優先され、`data:` URL は ID が `extensions` に宣言されている場合だけ数えます。
- `verifySb3ExtensionUrls(project, {fetch, timeoutMs})` は Manifest が挙げるすべての URL を取得し（リダイレクトは拒否）、各 URL が SHA-256 で固定したバイト列そのものを返さなければ投げます。そうでない SB3 は Plus ホストが `DIGEST_MISMATCH` で拒否するためです。検証した拡張 ID を返します。

## API

- `Sb3SavePayload`、`Sb3SaveFormat`、`sb3SavePayloads`、`sb3SaveFormats`、`sb3SaveFormatKey`
- `Sb3SaveSelection`、`Sb3SaveFormatSupport`、`Sb3SaveFormatKey`
- `Sb3SaveCapabilities`、`Sb3SaveRefusals`、`sb3SaveCapabilities`
- `sb3SaveFormatSupport`、`sb3SupportedSaveFormats`、`normalizeSb3SaveSelection`、`describeSb3SaveFormats`

依存はなく、独自のランタイムも持ちません。

## 開発

```bash
pnpm install
pnpm run check   # typecheck、テスト、ビルド、pack --dry-run
```

## ライセンス

[MPL-2.0](LICENSE)。語彙は [turbowarp-kamishibai-app](https://github.com/kubohiroya/turbowarp-kamishibai-app) の `src/builder/sb3-save-format.ts` から切り出しました。同じライセンス・同じ著者です。

## ホスト向けのそのほかの入口

エディターなどのホストが使う入口です。GUI のモジュールは import せず、必要な値・データ・コールバックはホストが渡します。

- `./project-payloads` — `createProjectPayloadCodec(archiveOptions)` は、作品の台本文書とアセットの置き場所を読み書きする codec（`inventory`、`configurePayloads`、`decodePayloads`、`encodePayloads`、`digest`、`bundleMaterials`）を返します。
- `./project-payload-host` — `createProjectPayloadService(codec)` は `createProjectPayloadHost(vm, options)` と `saveProjectForPackager(vm)` を返します。VM ごとに作るホストは `read`、`loaded`、`publication()`、`cacheEmbedding()`、`releaseAfterSave()`、`convert()` を持ちます。
- `./native-assets` — `createNativeAssetConversion(codec)` は `nativeAssetConversion(vm, vmModules, guard)` を返し、同梱の画像・音声をスプライトやステージにコスチューム・背景・音として追加します。
- `./payload-publication` — 下の「アセットの公開計画」を参照。

## Editor の実装との責務分担

Editor 独自実装の移管元とライセンス確認は [EDITOR-MIGRATION.md](EDITOR-MIGRATION.md) に記録しています。
追加した公開 API は GUI モジュールを import せず、ホストから必要な値・データ・コールバックを受け取ります。


## アセットの公開計画（Editor #933）

`./payload-publication` の `preparePayloadPublication(codec, inventory, ids, signal?)` は、選択した画像・音声・対応文書のバイト列をコピーし、SHA-256に基づく公開用ファイルを返します。`files`を読むたびにバイト列のコピーを返すため、公開アダプターが検証元を変更することはありません。GitHubや認証への依存はありません。

公開後は `plan.verify(siteURL, format, {fetch, signal})` で、`remote-cacheable` または `remote-non-cacheable` の各URLと元データの一致を検証します。`verifiedEntries()` は全項目が成功した後だけ利用できます。Nodeでも同じ計画・バイト照合を利用できますが、Nodeからの取得成功はブラウザーのCORS成功を証明しません。Editorでは実ブラウザーの匿名GETで検証します。

VM用ホストは `publication().prepare(ids, signal?)` を提供します。返る計画の `assertCurrent()`・`verify()`・`apply()` は作品切替・編集・取消・ホスト破棄を検査し、明示適用で選択項目だけを変更します。未選択項目の設定とキャッシュは維持し、永続化は通常のSB3保存で行います。公開処理や検証が失敗しても、埋め込みを削除しません。

作品データホストの `cacheEmbedding().apply()` は、任意の `diagnostics` として `sha256`、`reason`（`missing`・`corrupt`・`unavailable`）、代替元 `source`（`project`・`none`）を返します。作品内コピーはSHA-256を照合した場合だけ利用し、ストレージの生エラーは表示情報へ含めません。利用可能な場合はLoaderの `readWithStatus` で圧縮データの破損とストレージ障害を区別します。保存成功前にはclaimを解放しません。
