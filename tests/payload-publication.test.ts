// SPDX-License-Identifier: MPL-2.0
import {describe, expect, it} from 'vitest';
import JSZip from '@turbowarp/jszip';
import {createHash} from 'node:crypto';
import {createProjectPayloadCodec, type PayloadItem} from '../src/project-payloads.js';
import {createProjectPayloadService} from '../src/project-payload-host.js';
import {preparePayloadPublication} from '../src/payload-publication.js';

const codec = createProjectPayloadCodec({maxProjectBytes: 64 * 1024 * 1024, maxEntryBytes: 64 * 1024 * 1024});
const encode = (text: string) => new TextEncoder().encode(text);
const bytes = encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
const assetId = createHash('md5').update(bytes).digest('hex');
const filename = `${assetId}.svg`;
const id = `assets:${filename}`;
const base = 'https://author.example.test/story/';
const owner = 'kubohiroyakamishibairuntime4';
const source = 'scenes:\n  opening: []\n';
const response = (input: RequestInfo | URL, data: Uint8Array) => {
    const result = new Response(data as Uint8Array<ArrayBuffer>);
    Object.defineProperty(result, 'url', {value: String(input)});
    return result;
};
const available = () => new Map<string, PayloadItem>([[id, {kind: 'assets', key: filename, label: 'Sky', bytes: bytes.slice()}]]);

describe('publisher-independent payload snapshots', () => {
    it('deduplicates files and cannot be changed through caller buffers or exported bytes', async () => {
        const input = available();
        input.set('assets:second.svg', {...input.get(id)!, key: 'second.svg'});
        const preparing = preparePayloadPublication(codec, input, [...input.keys()]);
        input.get(id)!.bytes.fill(0);
        const plan = await preparing;
        expect(plan.files).toHaveLength(1);
        plan.files[0]!.bytes.fill(1);
        expect(plan.files[0]!.bytes).toEqual(bytes);
        expect(() => plan.verifiedEntries()).toThrow(/Verify/);
        const requests: RequestInit[] = [];
        await plan.verify(base, 'remote-cacheable', {fetch: async (url, init) => {
            requests.push(init!);
            return response(url, bytes);
        }});
        expect(requests).toHaveLength(2);
        expect(requests[0]).toMatchObject({credentials: 'omit', redirect: 'error', cache: 'no-store'});
        const entries = plan.verifiedEntries();
        entries.get(id)!.url = 'https://wrong.test/';
        entries.get(id)!.bytes!.fill(3);
        expect(plan.verifiedEntries().get(id)!.url).toBe(base + plan.items[0]!.path);
        expect(plan.verifiedEntries().get(id)!.bytes).toEqual(bytes);
    });

    it('invalidates verification after a failed URL, CORS error or cancellation', async () => {
        const plan = await preparePayloadPublication(codec, available(), [id]);
        await plan.verify(base, 'remote-cacheable', {fetch: async url => response(url, bytes)});
        await expect(plan.verify(base, 'remote-cacheable', {fetch: async () => {throw new TypeError('CORS');}})).rejects.toThrow();
        expect(() => plan.verifiedEntries()).toThrow(/Verify/);
        await expect(plan.verify(base, 'remote-cacheable', {fetch: async url => response(url, encode('different'))})).rejects.toThrow(/does not match/);
        expect(() => plan.verifiedEntries()).toThrow(/Verify/);
        const controller = new AbortController();
        controller.abort();
        await expect(plan.verify(base, 'remote-cacheable', {signal: controller.signal})).rejects.toThrow();
        expect(() => plan.verifiedEntries()).toThrow(/Verify/);
    });

    it('refuses unsafe site addresses before any network request', async () => {
        const plan = await preparePayloadPublication(codec, available(), [id]);
        for (const url of ['http://example.test/', 'https://user:secret@example.test/', base + '?token=secret', base + '#part', base.slice(0, -1)]) {
            await expect(plan.verify(url, 'remote-cacheable', {fetch: async () => {throw new Error('must not fetch');}})).rejects.toThrow(/HTTPS/);
        }
    });
});

function hostFixture() {
    const assets: Record<string, Uint8Array> = {[filename]: bytes.slice()};
    const json = {targets: [{isStage: true, costumes: [{assetId, md5ext: filename, dataFormat: 'svg', name: 'Sky'}], sounds: []}],
        extensionStorage: {[owner]: {source: {mode: 'embedded', text: source}}}};
    let changed = 0;
    const served = new Map<string, Uint8Array>();
    let beforeFetch: (() => void | Promise<void>) | undefined;
    const fetch: typeof globalThis.fetch = async input => {
        await beforeFetch?.();
        const data = served.get(String(input));
        return data ? response(input, data) : new Response('pending deployment', {status: 404});
    };
    const vm = {toJSON: () => JSON.stringify(json), serializeAssets: () => Object.entries(assets).map(([fileName, fileContent]) => ({fileName, fileContent})),
        runtime: {emitProjectChanged() {changed++;}}};
    const host = createProjectPayloadService(codec).createProjectPayloadHost(vm, {canEdit: true, fetch});
    const serve = (plan: Awaited<ReturnType<ReturnType<typeof host.publication>['prepare']>>) => {
        for (const file of plan.files) served.set(base + file.path, file.bytes);
    };
    return {host, assets, served, json, vm, serve, get changed() {return changed;}, set beforeFetch(run: (() => void | Promise<void>) | undefined) {beforeFetch = run;}};
}

describe('publishing data of the open project', () => {
    for (const format of ['remote-cacheable', 'remote-non-cacheable'] as const) {
        it(`changes only selected data to ${format}, preserving other settings and round-tripping bytes`, async () => {
            const f = hostFixture();
            const documentId = f.host.edit().items.find(item => item.kind === 'source')!.id;
            await f.host.edit().apply(new Map([[documentId, {format: 'embedded-data'}]]), new AbortController().signal);
            const plan = await f.host.publication().prepare([id]);
            f.serve(plan);
            expect(() => plan.apply()).toThrow(/Verify/);
            const before = f.changed;
            await plan.verify(base, format);
            expect(f.changed).toBe(before);
            expect(plan.apply()).toBe(1);
            expect(f.host.edit().items.find(item => item.id === documentId)!.format).toBe('embedded-data');
            const zip = new JSZip();
            zip.file(filename, bytes);
            f.host.writeZip(zip);
            const saved = JSON.parse(await zip.file('project.json')!.async('string'));
            expect(saved.turboWarpPlusPayloads.entries.find((entry: any) => entry.kind === 'assets')).toMatchObject({format,
                url: base + plan.files[0]!.path, sha256: plan.files[0]!.sha256});
            const reopened = await codec.decodePayloads(await zip.generateAsync({type: 'uint8array'}), {
                fetch: async input => response(input, f.served.get(String(input))!), approve: async () => false});
            const archive = await JSZip.loadAsync(reopened.input);
            expect(await archive.file(filename)!.async('uint8array')).toEqual(bytes);
            expect(JSON.parse(await archive.file('project.json')!.async('string')).extensionStorage[owner].source.text).toBe(source);
        });
    }

    it('publishes and restores a supported document owner without requiring a native asset', async () => {
        const f = hostFixture();
        const documentId = f.host.publication().items.find(item => item.kind === 'source')!.id;
        const plan = await f.host.publication().prepare([documentId]);
        f.serve(plan);
        await plan.verify(base, 'remote-cacheable');
        plan.apply();
        const zip = new JSZip();zip.file(filename, bytes);f.host.writeZip(zip);
        const reopened = await codec.decodePayloads(await zip.generateAsync({type: 'uint8array'}), {
            fetch: async input => response(input, f.served.get(String(input))!), approve: async () => false});
        const archive = await JSZip.loadAsync(reopened.input);
        expect(JSON.parse(await archive.file('project.json')!.async('string')).extensionStorage[owner].source.text).toBe(source);
    });

    for (const change of ['edit', 'load', 'dispose', 'cancel'] as const) {
        it(`refuses the old plan after ${change} while a URL is being verified`, async () => {
            const f = hostFixture();
            const controller = new AbortController();
            const plan = await f.host.publication().prepare([id], controller.signal);
            f.serve(plan);
            f.beforeFetch = () => {
                if (change === 'edit') f.assets[filename] = encode('edited');
                if (change === 'load') f.host.loadStarted();
                if (change === 'dispose') f.host.dispose();
                if (change === 'cancel') controller.abort();
            };
            await expect(plan.verify(base, 'remote-cacheable')).rejects.toThrow();
            expect(() => plan.apply()).toThrow();
            expect(f.changed).toBe(0);
        });
    }
    it('retains its selected IDs when the caller later edits the selection array', async () => {
        const f = hostFixture();const ids = [id];
        const plan = await f.host.publication().prepare(ids);f.serve(plan);
        ids.length = 0;f.assets[filename] = encode('edited');
        await expect(plan.verify(base, 'remote-cacheable')).rejects.toThrow();
        expect(() => plan.apply()).toThrow();expect(f.changed).toBe(0);
    });

    it('rejects application after the successful verification signal is cancelled', async () => {
        const f = hostFixture();
        const plan = await f.host.publication().prepare([id]);f.serve(plan);
        const controller = new AbortController();
        await plan.verify(base, 'remote-cacheable', controller.signal);
        controller.abort();
        expect(() => plan.apply()).toThrow();expect(f.changed).toBe(0);
    });
});
