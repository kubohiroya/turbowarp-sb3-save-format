// SPDX-License-Identifier: MPL-2.0
import {createHash} from 'node:crypto';
import {describe, expect, it, vi} from 'vitest';
import JSZip from '@turbowarp/jszip';
import {createProjectPayloadCodec} from '../src/project-payloads.js';
import {createProjectPayloadService} from '../src/project-payload-host.js';

const codec = createProjectPayloadCodec({maxProjectBytes: 64 * 1024 * 1024, maxEntryBytes: 64 * 1024 * 1024});
const {createProjectPayloadHost} = createProjectPayloadService(codec);
const runtime = 'kubohiroyakamishibairuntime4';
const source = "kamishibai: '4.0'\nscenes:\n  opening: []\n";
const bytes = new TextEncoder().encode(source);
const sha256 = createHash('sha256').update(bytes).digest('hex');
const projectURI = 'https://projects.example.test/documents';
const otherSource = {source: {mode: 'embedded', text: 'Unregistered owner data'}};

function fixture(bundled: boolean) {
    const documents = {
        source: {mode: 'embedded', displayName: 'main.yml', text: source},
        sourceDocuments: {files: {'chapter.yml': {source, sha256}}}
    };
    const owner = bundled ? {kubohiroyakamishibai4: {components: {[runtime]: documents}}} : {[runtime]: documents};
    return {targets: [], extensionStorage: {...owner, unknownOwner: structuredClone(otherSource)}};
}

async function openDocuments(bundled: boolean) {
    let json = fixture(bundled);
    const items = codec.inventory(json, {});
    const fetchDocument: typeof fetch = vi.fn(async input => {
        const response = new Response(bytes);
        Object.defineProperty(response, 'url', {value: String(input)});
        return response;
    });
    const settings = await codec.configurePayloads(items, new Map([...items].map(([id, item]) =>
        [id, {format: 'remote-cacheable' as const, url: `https://documents.example.test/${item.label}`}]
    )), {fetch: fetchDocument});
    const remote = codec.encodePayloads(json, {}, settings);
    const archive = new JSZip();
    for (const [path, content] of Object.entries(remote.files)) archive.file(path, content);
    const cache = {
        get: vi.fn(async () => bytes),
        put: vi.fn(async () => undefined),
        describe: vi.fn(async () => 1),
        releaseClaims: vi.fn(async () => ({released: 1, freed: bytes.length}))
    };
    const emitProjectChanged = vi.fn();
    const vm = {toJSON: () => JSON.stringify(json), serializeAssets: () => [], runtime: {emitProjectChanged}};
    const host = createProjectPayloadHost(vm, {cache, fetch: fetchDocument, approve: async () => true,
        canEdit: true, bucket: () => projectURI, projectName: () => 'Documents'});
    host.loadStarted();
    const decoded = await host.read(await archive.generateAsync({type: 'uint8array'}), undefined);
    json = decoded.project;
    await host.loaded(decoded, undefined);
    return {host, cache, emitProjectChanged, items, json};
}

describe.each([false, true])('cached documents (bundled owner: %s)', bundled => {
    it('records separate names and URLs for identical documents without guessing unknown owners', async () => {
        const {host, cache, items} = await openDocuments(bundled);
        const key = bundled ? 'bundled' : 'unbundled';
        expect([...items.keys()]).toEqual([`source:${key}`, `source:${key}/chapter.yml`]);
        expect(cache.put).toHaveBeenCalledExactlyOnceWith(sha256, bytes, expect.objectContaining({label: {
            ref: `source:${key}`, kind: 'document', name: 'main.yml',
            url: 'https://documents.example.test/main.yml', projectName: 'Documents'
        }}));
        expect(cache.describe).toHaveBeenCalledExactlyOnceWith(sha256, [{
            ref: `source:${key}/chapter.yml`, kind: 'document', name: 'chapter.yml',
            url: 'https://documents.example.test/chapter.yml', projectName: 'Documents'
        }]);
        const unknown = 'f'.repeat(64);
        expect(await host.cacheEmbedding().apply([unknown], {format: 'embedded-data'})).toEqual({
            embedded: [], skipped: [{sha256: unknown, reason: 'not-in-project'}], releasable: []
        });
    });

    it('rejects embedding if source text changes while a cached document is being read', async () => {
        const {host, cache, emitProjectChanged, json} = await openDocuments(bundled);
        let finish!: () => void;
        let reading!: () => void;
        const started = new Promise<void>(resolve => { reading = resolve; });
        const pending = new Promise<void>(resolve => { finish = resolve; });
        cache.get.mockImplementationOnce(async () => { reading(); await pending; return bytes; });
        const embedding = host.cacheEmbedding().apply([sha256], {format: 'embedded-file'});
        await started;
        const storage: any = json.extensionStorage;
        const documents = bundled ? storage.kubohiroyakamishibai4.components[runtime] : storage[runtime];
        documents.source.text = 'Edited while reading the cache';
        finish();
        await expect(embedding).rejects.toThrow(/changed/i);
        expect(emitProjectChanged).not.toHaveBeenCalled();
        expect(cache.releaseClaims).not.toHaveBeenCalled();
        expect(host.edit().items.map(item => item.format)).toEqual(['remote-cacheable', 'remote-cacheable']);
    });

    it.each(['embedded-data', 'embedded-file'] as const)('saves and reopens %s without fetching, retaining each origin and owner metadata', async format => {
        const {host, cache, emitProjectChanged, items, json} = await openDocuments(bundled);
        const expectedDocuments = structuredClone(json.extensionStorage);
        const outcome = await host.cacheEmbedding().apply([sha256], {format});
        expect(outcome.embedded.map(item => item.id)).toEqual([...items.keys()]);
        expect(outcome.releasable).toEqual([sha256]);
        expect(emitProjectChanged).toHaveBeenCalledTimes(1);
        expect(await host.releaseAfterSave([sha256])).toMatchObject({released: 0, kept: [{sha256, reason: 'not-saved'}]});
        expect(cache.releaseClaims).not.toHaveBeenCalled();

        const archive = host.writeZip(new JSZip());
        const written = JSON.parse(await archive.file('project.json')!.async('string'));
        expect(written[codec.payloadKey].entries.map((entry: any) => entry.format)).toEqual([format, format]);
        const fetchOffline = vi.fn(async () => { throw new Error('Network is offline'); });
        const reopened = await codec.decodePayloads(await archive.generateAsync({type: 'uint8array'}), {fetch: fetchOffline});
        expect(fetchOffline).not.toHaveBeenCalled();
        expect(reopened.project.extensionStorage).toEqual(expectedDocuments);
        expect(reopened.project.extensionStorage.unknownOwner).toEqual(otherSource);
        expect(reopened.origins).toEqual(new Map([...items].map(([id, item]) =>
            [id, {url: `https://documents.example.test/${item.label}`, sha256}]
        )));
        expect(await host.releaseAfterSave([sha256])).toMatchObject({released: 1, kept: []});
        expect(cache.releaseClaims).toHaveBeenCalledExactlyOnceWith([{bucket: projectURI, key: sha256}]);
    });
});
